// Fail closed: never publish a replacement that cannot authenticate the two accounts.
const keys=['ANDY_ADMIN_EMAIL','ANDY_RECIPIENT_EMAIL'];
const values=keys.map(k=>(process.env[k]||'').trim().toLowerCase());
const missing=keys.filter((k,i)=>!values[i]||!/^\S+@\S+\.\S+$/.test(values[i])||values[i].endsWith('.invalid'));
if(missing.length||values[0]===values[1]){
 console.error('Release blocked: configure the distinct private login identifiers in the Production environment: '+keys.join(', '));
 process.exit(1);
}
console.log('Private login configuration present.');
