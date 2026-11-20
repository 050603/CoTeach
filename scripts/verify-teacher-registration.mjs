// Runs the complete migration chain and registration/review routes against disposable PostgreSQL only.
import { spawnSync } from 'node:child_process';
const name = `openpbl-teacher-check-${Date.now()}`;
function run(cmd,args,options={}) { const r=spawnSync(cmd,args,{encoding:'utf8',timeout:180000,...options}); if(r.status!==0) throw new Error(r.stdout+'\n'+r.stderr); return r.stdout; }
try {
 run('docker',['run','--detach','--rm','--name',name,'--publish','127.0.0.1::5432','--tmpfs','/var/lib/postgresql/data:rw','--env','POSTGRES_HOST_AUTH_METHOD=trust','pgvector/pgvector:0.8.6-pg16']);
 for(let i=0;i<40;i++){if(spawnSync('docker',['exec',name,'pg_isready','-U','postgres'],{stdio:'ignore'}).status===0) break; await new Promise(r=>setTimeout(r,500));}
 const address=run('docker',['port',name,'5432/tcp']).trim();
 const env={...process.env,DATABASE_URL:`postgresql://postgres@${address}/postgres?schema=public`,JWT_SECRET:'isolated-teacher-check-secret-01234567890123456789',REDIS_URL:'',PROVIDER_CONFIG_DATABASE_URL:'',PROVIDER_CONFIG_ENCRYPTION_KEY:Buffer.alloc(32,1).toString('base64'),OPENPBL_VERIFICATION_MARKER:'teacher-registration-disposable'};
 run('node',['node_modules/prisma/build/index.js','migrate','deploy'],{env});
 console.log('PASS complete migration chain');
 console.log(run('pnpm',['exec','tsx','scripts/verify-teacher-registration.ts'],{env}));
} finally {spawnSync('docker',['stop',name],{stdio:'ignore'});}
