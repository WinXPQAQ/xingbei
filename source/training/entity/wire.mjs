import { createHash } from 'node:crypto';
import { ENTITY_SCHEMA, entitySnapshotKey } from './observation.mjs';

// Fixed checkpoint vocabulary: no hashing, learning or hidden state here.
// This is a transport representation of exactly the model's sparse features.
export function createWireEncoder(symbols, { delta = false, cachePrefix = false, borrowTokens = false } = {}) {
  let previousKey, prefixId = 0;
  let packedKey, packedPrefix;
  if (!Array.isArray(symbols) || symbols[0] !== '<pad>' || symbols[1] !== '<unknown>' ||
      new Set(symbols).size !== symbols.length || symbols.some(s => typeof s !== 'string'))
    throw new Error('Invalid entity vocabulary');
  const cat=new Map(),num=new Map(),ref=new Map(),targetRole=new Map();
  symbols.forEach((symbol,i)=>{
    const split=symbol.indexOf('=');
    if(split>=0){
      const key=symbol.slice(0,split);
      if(!cat.has(key))cat.set(key,new Map());
      cat.get(key).set(symbol.slice(split+1),i);
    }else if(symbol.startsWith('number:'))num.set(symbol.slice(7),i);
    else if(symbol.startsWith('ref:targets:'))targetRole.set(Number(symbol.slice(12)),i);
    else if(symbol.startsWith('ref:'))ref.set(symbol.slice(4),i);
  });
  const kinds=cat.get('kind');
  const vocabulary = createHash('sha256').update(JSON.stringify(symbols)).digest('hex');

  const text = value => value == null ? 'None' : value === true ? 'True' : value === false ? 'False' : String(value);
  const pack = token => {
    const features = [kinds?.get(token.kind)??1], weights = [1], roles = [], targets = [];
    for (const key in token.categorical) {
      if(!Object.hasOwn(token.categorical,key))continue;
      const value=token.categorical[key],index=cat.get(key);
      if (value === undefined) continue; // Same as JSON omission in the raw path.
      for (const item of Array.isArray(value) ? value : [value]) {
        features.push(index?.get(text(item))??1); weights.push(1);
      }
    }
    for (const key in token.numbers) {
      const value=token.numbers[key];
      if(value==null||!Object.hasOwn(token.numbers,key))continue;
      if (!Number.isFinite(Number(value))) throw new Error('Nonfinite numeric feature');
      features.push(num.get(key)??1); weights.push(Math.sign(value) * Math.log1p(Math.abs(value)));
    }
    for(const role in token.refs){
      if(!Object.hasOwn(token.refs,role))continue;
      const pointers=token.refs[role],index=ref.get(role)??1;
      for(let i=0;i<pointers.length;i++){
        roles.push(role==='targets'?(targetRole.get(i)??1):index);targets.push(pointers[i]);
      }
    }
    return [features, weights, roles, targets];
  };
  // In tensor mode the worker owns the raw snapshot and never edits board tokens.
  // Each vocabulary gets its own IDs, even when two policies share the same board.
  const packedTokens = new WeakMap();
  const packBorrowed = token => {
    let packed = packedTokens.get(token);
    if (!packed) {
      packed = pack(token);
      packedTokens.set(token, packed);
    }
    return packed;
  };
  return observation => {
    if (observation.schema !== ENTITY_SCHEMA) throw new Error('Incompatible entity schema');
    const question = observation.entities[observation.question].categorical;
    const snapshotKey = entitySnapshotKey(observation);
    const fresh = !snapshotKey || snapshotKey !== previousKey;
    if (delta && fresh) { previousKey = snapshotKey; prefixId++; }
    const prefix = delta && fresh ? observation.entities.slice(0, observation.question).map(pack) : null;
    let entities;
    if (borrowTokens && !delta) {
      entities = observation.entities.map(packBorrowed);
    } else if(cachePrefix&&!delta&&snapshotKey){
      if(packedKey!==snapshotKey){
        packedKey=snapshotKey;
        packedPrefix=observation.entities.slice(0,observation.question).map(pack);
      }
      // A caller owns its arrays. Reuse the expensive feature work, never
      // expose mutable cached arrays to another observation.
      entities=[...packedPrefix.map(token=>token.map(values=>values.slice())),
        ...observation.entities.slice(observation.question).map(pack)];
    }else entities=(delta?observation.entities.slice(observation.question):observation.entities).map(pack);
    return { schema: ENTITY_SCHEMA, wire: delta ? 'sparse-delta-v1' : 'sparse-v1', vocabulary, question: observation.question,
      ...(delta ? { prefixId, ...(fresh ? { prefix } : {}) } : {}),
      decision_type: question.type, decision_stage: question.stage ?? 'complete', decision_skill: question.skill ?? null,
      entities, candidates: observation.candidates.map(pack) };
  };
}
