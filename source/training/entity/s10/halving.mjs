import assert from 'node:assert/strict';
export const minFirst=(n,budget)=>budget===128?(n<=16?4:n<=32?2:1):2;
export function schedule(n,budget,minFirst=2){
  if(n===1)return [[1,budget]];
  // Reserve at least one new simulation for each later survivor. With an
  // odd excess, charge one extra complete odd-width round before the final.
  const widths=[];
  for(let a=n;a>2;a=Math.ceil(a/2))widths.push(a);
  widths.push(2);
  const available=(i,b)=>{
    if(i===widths.length)return b===0;
    const a=widths[i],min=i?1:minFirst;
    if(i===widths.length-1)return b%a===0&&b>=min*a?[[a,b/a]]:null;
    const ideal=Math.floor(b/(widths.length-i)/a);
    const choices=Array.from({length:Math.max(0,Math.floor(b/a)-min+1)},(_,j)=>min+j);
    for(const m of choices.sort((x,y)=>Math.abs(x-ideal)-Math.abs(y-ideal))){
      const rest=available(i+1,b-a*m);
      if(rest)return [[a,m],...rest];
    }
    return null;
  };
  const result=available(0,budget);
  assert(result,'insufficient balanced budget');
  return result;
}
export function estimate(xs){
  const q=xs.reduce((a,b)=>a+b,0)/xs.length;
  return {q,se:xs.length===1?null:Math.sqrt(xs.reduce((s,x)=>s+(x-q)**2,0)/(xs.length*(xs.length-1)))};
}
export function trim(rows,limit=16){
  const sorted=rows.slice().sort((a,b)=>b.p-a.p);
  if(rows.length<=limit)return sorted;
  const keep=new Set(),seen=new Set();
  for(const a of sorted){
    if(a.rank>=2||a.target==null)continue;
    const key=a.rank+'/'+a.target;
    if(keep.size<limit&&!seen.has(key)){keep.add(a);seen.add(key);}
  }
  assert(keep.size<=limit);
  const key=a=>JSON.stringify([a.direction,a.skill??a.family,a.target]);
  const classes=new Set([...keep].map(key));
  for(const a of sorted)if(keep.size<limit&&!classes.has(key(a))){
    keep.add(a);classes.add(key(a));
  }
  for(const a of sorted)if(keep.size<limit)keep.add(a);
  return [...keep];
}
