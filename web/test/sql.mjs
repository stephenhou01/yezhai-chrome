export function testSQL(db){
  const sql=(strings,...values)=>{
    const query=strings.reduce((s,v,i)=>s+(i?'$'+i:'')+v,'');
    const run=client=>client.query(query,values).then(r=>r.rows);
    return {run, then:(resolve,reject)=>run(db).then(resolve,reject)};
  };
  sql.transaction=queries=>db.transaction(async tx=>{
    const out=[];
    for(const q of queries) out.push(await q.run(tx));
    return out;
  });
  return sql;
}
