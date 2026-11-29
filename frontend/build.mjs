// Erasable TypeScript, static named imports, isolated module factories. No runtime library.
import { stripTypeScriptTypes } from 'node:module';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.dirname(fileURLToPath(import.meta.url)), modules = new Map();
async function compile(id) {
  if (modules.has(id)) return;
  modules.set(id, '');
  let js = stripTypeScriptTypes(await readFile(path.join(root,'src',id),'utf8'), {mode:'strip'});
  const dependencies = [], names = [];
  js = js.replace(/import\s*\{([^}]+)\}\s*from\s*['"]([^'"]+)['"];?/g, (_,bindings,target) => {
    if (!target.startsWith('.') || !target.endsWith('.ts')) throw new Error(`Non-local import: ${target}`);
    const dep = path.posix.normalize(path.posix.join(path.posix.dirname(id),target));
    if (dep.startsWith('../')) throw new Error('Import escapes source tree');
    dependencies.push(dep);
    return `const {${bindings.split(',').map(p=>p.trim().replace(/\s+as\s+/,':')).join(',')}} = load(${JSON.stringify(dep)});`;
  });
  js = js.replace(/export\s+(async\s+)?(function|class|const|let)\s+(\w+)/g, (_,async,kind,name) => {
    names.push(name); return `${async??''}${kind} ${name}`;
  });
  if (/^\s*(?:import|export)\b/m.test(js)) throw new Error(`Unsupported module syntax in ${id}`);
  modules.set(id,`${js}\nObject.assign(exports,{${names.join(',')}});`);
  for (const dep of dependencies) await compile(dep);
}
await compile('card.ts');
const factories = [...modules].map(([id,body])=>`${JSON.stringify(id)}:(exports,load)=>{\n${body}\n}`).join(',\n');
const output = `/* Dynamic Energy Dashboard — MIT — frontend 0.2.0 */\n(()=>{const factories={${factories}};const cache=Object.create(null);function load(id){if(cache[id])return cache[id];if(!factories[id])throw new Error('Unknown module '+id);const exports=cache[id]={};factories[id](exports,load);return exports;}load('card.ts');})();\n`;
if (Buffer.byteLength(output)>125_000) throw new Error('Bundle exceeds safe inline resource size');
await mkdir(path.join(root,'dist'),{recursive:true});
await writeFile(path.join(root,'dist','dynamic-energy-dashboard.js'),output);
console.log(JSON.stringify({bytes:Buffer.byteLength(output),modules:modules.size,file:'dist/dynamic-energy-dashboard.js'}));
