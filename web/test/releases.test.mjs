import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,createHash,sign} from 'node:crypto';
import {rank,id,valid,releases} from '../lib/releases.mjs';
import {rank as clientRank} from '../../extension/release.js';
import {channel} from '../../extension/release-key.js';

test('release ordering and signed file integrity',async()=>{
  for(const v of ['1.0.0','2.10.1','65535.65535.65535','0.0.0','2.03.5','2.1','1.2.65536','3.3.3-beta']){
    assert.equal(rank(v),clientRank(v));
  }
  assert(rank('2.10.0')>rank('2.9.99'));
  assert.equal(rank('1.1.65536'),0);
  const {privateKey,publicKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  const hash=x=>createHash('sha256').update(x).digest('hex');
  const files='{}',zip=Buffer.from('sample').toString('base64');
  const header=JSON.stringify({protocol:1,id,notes:'test',version:'2.3.1',digest:hash(files),zipDigest:hash('sample')});
  const signature=sign('sha256',Buffer.from(header),{key:privateKey,dsaEncoding:'ieee-p1363'}).toString('base64');
  const data={header,signature,files,zip};
  assert(valid(data,publicKey));
  for(const field of ['header','files','signature','zip'])assert(!valid({...data,[field]:'invalid'},publicKey));
  assert(!valid(data));
  const req=new Request('https://local.test/api/updates',{method:'POST',headers:{'X-Yezhai-Channel':channel},body:JSON.stringify(data)});
  assert.equal((await releases(req)).status,403);
  assert.equal((await releases(new Request('https://local.test/api/updates'))).status,404);
});
