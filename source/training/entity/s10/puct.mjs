import assert from 'node:assert/strict';

export const sign=team=>team==='red'?1:-1;
export function node(seat,team,stage,logits,v,tau=1.4,epsilon=.1) {
  const max=Math.max(...logits);
  const w=logits.map(z=>Math.exp((z-max)/tau)), sum=w.reduce((a,b)=>a+b);
  assert(Number.isFinite(sum)&&sum>0&&w.length>=2);
  return {seat,stage,side:sign(team),v:sign(team)*v,
    edges:w.map((p,i)=>({i,p:(1-epsilon)*p/sum+epsilon/w.length,n:0,w:0,busy:0}))};
}
export function select(t,root,c=1.5) {
  const total=t.edges.reduce((s,e)=>s+e.n+e.busy,0);
  // At the root complete one sweep of the legal command tree before revisiting.
  // Thereafter use the same adversarial PUCT as in the interior.
  const pending=root?t.edges.filter(e=>!e.done&&!e.busy):[];
  const visits=t.edges.reduce((s,e)=>s+e.n,0);
  const fpu=t.parentMean===true?(visits?t.side*t.edges.reduce((s,e)=>s+e.w,0)/visits:0):t.side*t.v;
  const score=e=>{
    const n=e.n+e.busy;
    const q=n?(t.side*e.w-e.busy)/n:fpu;
    return q+c*e.p*Math.sqrt(1+total)/(1+n);
  };
  const edges=pending.length?pending:t.edges;
  const edge=edges.reduce((a,b)=>score(b)>score(a)?b:a);
  edge.busy++;
  return edge;
}
export function backup(path,red) {
  assert(Number.isFinite(red)&&Math.abs(red)<=1);
  for(const e of path){assert(e.busy>0);e.busy--;e.n++;e.w+=red;}
}
export const best=edges=>edges.reduce((a,b)=>b.n>a.n||b.n===a.n&&b.p>a.p?b:a);
