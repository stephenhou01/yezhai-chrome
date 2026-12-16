import {chromium} from 'playwright';
import assert from 'node:assert/strict';

const browser=await chromium.launch({executablePath:process.env.CHROME});
try{
  const page=await browser.newPage({viewport:{width:360,height:810}});
  page.setDefaultTimeout(5000);
  const token='a'.repeat(43),origin='http://127.0.0.1:3462';
  const email='reader@example.invalid',errors=[],calls=[];
  let session=null,joined=false,conflict=true;
  const owner={role:'owner',space_mb:1024,members:[],invites:[]};
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/api/**',async route=>{
    const req=route.request(),path=new URL(req.url()).pathname,action=path.split('/').pop();
    calls.push(path);
    const body=req.postDataJSON()||{};
    let json={success:true};
    if(action==='get-session')json=session;
    if(path.endsWith('sign-in/email'))json=session={user:{email,emailVerified:true,id:'id'},session:{id:'local'}};
    if(action==='connections')json={connections:[]};
    if(action==='status')json={id:'id',role:joined?'member':'owner',count:0,removed:0};
    if(['devices','trash','backups'].includes(action))json=[];
    if(action==='team')json=joined?{role:'member',paused:false,today:1,daily:50,monthly:1e6,tokens:300}:owner;
    if(action==='invite-preview')json={valid:true,host:'t***@example.invalid'};
    if(action==='join'){
      assert.equal(body.token,token);
      if(conflict){conflict=false;return route.fulfill({status:409,json:{error:'邀请已失效，请联系邀请人。'}})}
      joined=true;
    }
    if(action==='invite'){
      assert.deepEqual(body,{uses:1,days:7,shares:{bailian:false,openai:true,baidu:true,dropbox:false}});
      json={token};owner.invites.push({id:'i',used:0,max_uses:1});
    }
    if(action==='cancel-invite'){
      owner.invites=[];
      owner.members=[{id:'test-user',version:'first',email:'member@example.invalid',daily:50,monthly:1000000,output:4096,
        space_mb:100,paused:false,model:'',usd:0,shares:{openai:true}}];
    }
    if(action==='member'){
      assert.equal(body.version,'first');
      owner.members[0]={...owner.members[0],daily:10,version:'second',shares:{}};
      return route.fulfill({status:409,json:{error:'账号或邀请状态已变化，请刷新后重试。'}});
    }
    await route.fulfill({json});
  });
  const click=name=>page.getByRole('button',{name,exact:true}).click();
  await page.goto(origin+'/#invite='+token);
  await page.getByRole('heading',{name:'注册账号'}).waitFor();
  assert(!page.url().includes(token));
  await page.fill('[type=email]',email);
  await page.fill('[type=password]','12345678');
  await click('注册并发送验证码');
  await page.fill('[name=otp]','123456');
  await click('验证邮箱');
  await page.fill('[type=password]','12345678');
  await click('登录');
  await click('用 '+email+' 加入');
  await page.waitForFunction(()=>document.querySelector('[role=status]').textContent.length>0);
  assert.equal(await page.innerText('[role=status]'),'邀请已失效，请联系邀请人。');
  await click('用 '+email+' 加入');
  await page.getByText('子账号 · 共享服务已启用').waitFor();
  assert(!await page.getByText(/子账号管理/).count());
  assert(await page.evaluate(()=>!location.hash&&!sessionStorage.getItem('invite')&&document.documentElement.scrollWidth<=innerWidth));
  joined=false;
  await page.reload();
  await page.getByText('子账号管理 · 0').click();
  assert.equal(await page.locator('#inviteForm [type=checkbox]').count(),4);
  assert.equal(await page.locator('#inviteForm :checked[type=checkbox]').count(),0);
  await page.check('[name=baidu]');
  await page.check('[name=openai]');
  await click('生成邀请链接');
  assert.equal(await page.locator('input[readonly]').inputValue(),origin+'/#invite='+token);
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  assert.equal(await page.locator('#inviteForm :checked[type=checkbox]').count(),0);
  await click('撤销邀请');
  await page.locator('input[readonly]').waitFor({state:'detached'});
  await page.locator('.member summary').click();
  await page.fill('.member [name=daily]','17');
  await click('保存权限和额度');
  await page.getByText('账号或邀请状态已变化，请刷新后重试。').waitFor();
  assert.equal(await page.inputValue('.member [name=daily]'),'10');
  assert(!await page.isChecked('.member [name=openai]'));
  assert(!errors.length,errors.join(','));
  console.log('Invite, signup, verification, member mode, owner link and revoke passed',calls.length);
}finally{await browser.close()}
