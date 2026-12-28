import { readFile, writeFile } from 'node:fs/promises';
import { resolve, relative, isAbsolute } from 'node:path';
import { reconcileLegacyRows } from './reconcile-legacy.mjs';
// Input is a reviewed private export; no database or network connection is used.
const [rowsPath,definitionsPath,outputPath]=process.argv.slice(2);
if(!rowsPath||!definitionsPath||!outputPath) throw new Error('Usage: node scripts/v2/reconcile-cli.mjs <rows.json> <definitions.json> <private-output.json outside repository>');
const destination=resolve(outputPath), repoRoot=resolve(import.meta.dirname,'../..');
const rel=relative(repoRoot,destination);
if(rel===''||(!rel.startsWith('..'+(process.platform==='win32'?'\\':'/'))&&rel!=='..'&&!isAbsolute(rel))) throw new Error('Keep private output outside the repository');
const rows=JSON.parse(await readFile(rowsPath,'utf8'));
const definitions=JSON.parse(await readFile(definitionsPath,'utf8'));
const result=reconcileLegacyRows(rows,definitions);
await writeFile(destination,JSON.stringify(result,null,2)+'\n',{mode:0o600,flag:'wx'});
console.log(JSON.stringify(result.summary,null,2));
