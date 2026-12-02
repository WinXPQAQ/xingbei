// Parse every Mermaid block of the manual. Usage: node check.mjs <turn-manual-dir>
import { JSDOM } from 'jsdom';
import fs from 'node:fs'; import path from 'node:path';
const dom = new JSDOM('<!doctype html><body></body>');
globalThis.window = dom.window; globalThis.document = dom.window.document;
for (const k of ['DOMParser', 'Element', 'HTMLElement', 'Node', 'navigator']) try { globalThis[k] ??= dom.window[k]; } catch {}
const { default: mermaid } = await import('mermaid');
mermaid.initialize({ startOnLoad: false });
const dir = process.argv[2], F = String.fromCharCode(96).repeat(3);
let n = 0; const bad = [];
for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.md'))) {
  const t = fs.readFileSync(path.join(dir, f), 'utf8');
  const re = new RegExp(F + 'mermaid\\n([\\s\\S]*?)' + F, 'g'); let m;
  while ((m = re.exec(t))) { n++; try { await mermaid.parse(m[1]); } catch (e) { bad.push(f + ': ' + String(e.message).slice(0, 200)); } }
}
console.log(n, 'diagrams', bad.length, 'errors'); if (bad.length) { console.log(bad.slice(0, 8).join('\n')); process.exitCode = 1; }
