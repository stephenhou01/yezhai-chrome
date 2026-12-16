import {chromium} from 'playwright';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';
const dir=resolve(process.env.EXTENSION_DIR||'../extension');
const ctx=await chromium.launchPersistentContext('',{headless:true,channel:'chromium',executablePath:process.env.CHROME,
  args:['--disable-extensions-except='+dir,'--load-extension='+dir]});
try{
  const p=await ctx.newPage(),errors=[];
  p.setDefaultTimeout(5000);
  p.on('pageerror',e=>errors.push(e.message));
  await ctx.route(/^https?:/,r=>r.fulfill({json:{empty:true}}));
  await p.setViewportSize({width:530,height:740});
  await p.goto('chrome-extension://eafjanbmbhkipihmlkfifdaackbjbapc/panel.html');
  await p.click('[data-view=notes]');
  const nav=p.locator('#noteNav'),divider=p.locator('#noteDivider');
  const width=async()=>Math.round((await nav.boundingBox()).width);
  const slide=async dx=>{
    const {x,y,width,height}=await divider.boundingBox();
    await p.mouse.move(x+width/2,y+height/2);
    await p.mouse.down();await p.mouse.move(x+dx+width/2,y+height/2,{steps:8});await p.mouse.up();
  };
  const initial=await width();
  await slide(65);assert.equal(await width(),initial+65);
  await slide(-90);assert.equal(await width(),initial-25);
  await divider.press('ArrowLeft');assert.equal(await width(),initial-35);
  const saved=await width();
  const note=t=>p.locator('#noteList button').filter({hasText:t});
  const folder=t=>p.locator('#folderList').getByRole('button',{name:t,exact:true});
  const titles=()=>p.locator('#noteList strong').allTextContents();
  const addFolder=async name=>{
    await p.click('#addFolder');await p.fill('#folderInput',name);await p.press('#folderInput','Enter');
    await folder(name).waitFor();
  };
  await addFolder('工作');await addFolder('读书');
  await folder('全部笔记').click();
  const create=async(title,body)=>{
    await p.click('#newNote');
    await p.fill('#noteTitle',title);await p.fill('#noteText',body);
    await p.locator('#noteStatus').getByText('已存本机').waitFor();
    await note(title).waitFor({state:'attached'});
  };
  await create('周会纪要','复盘这周的用户访谈，周五整理反馈。');
  await create('阅读清单','《人类群星闪耀时》\n《一间自己的房间》');
  await create('旅行计划','从苏州出发，沿着运河骑行。\n记得带上相机和备用电池。');
  await create('设计讨论','周三 14:30\n确认新首页的文案与配色。');
  await note('周会纪要').dragTo(folder('工作'));
  await note('阅读清单').dragTo(folder('读书'));
  await note('设计讨论').dragTo(folder('工作'));
  await folder('工作').click();
  assert.deepEqual(await titles(),['设计讨论','周会纪要']);
  await note('周会纪要').dragTo(note('设计讨论'),{targetPosition:{x:20,y:5}});
  assert.deepEqual(await titles(),['周会纪要','设计讨论']);
  await note('设计讨论').press('Alt+ArrowUp');
  assert.deepEqual(await titles(),['设计讨论','周会纪要']);
  await folder('全部笔记').click();
  await p.click('#galleryView');
  await p.screenshot({path:'../.build/notes-gallery.png'});
  const cards=await titles();
  await note(cards.at(-1)).dragTo(note(cards[0]),{targetPosition:{x:10,y:40}});
  assert.deepEqual(await titles(),[cards.at(-1),...cards.slice(0,-1)]);
  const after=await titles();
  await note('阅读清单').click();
  assert.equal(await p.inputValue('#noteTitle'),'阅读清单');
  await p.click('#backGallery');
  await p.reload();
  await p.click('[data-view=notes]');
  await p.waitForSelector('#noteWorkspace #noteList button');
  await p.waitForFunction(expected=>document.getElementById("noteNav").offsetWidth===expected,saved);
  assert.equal(await width(),saved);
  assert.deepEqual(await titles(),after);
  await folder('工作').dragTo(folder('读书'),{targetPosition:{x:15,y:26}});
  assert.deepEqual(await p.locator('#folderList span').allTextContents(),['全部笔记','未分类','读书','工作']);
  await folder('工作').click();
  await p.click('#editFolder');await p.fill('#folderInput','工作记录');await p.press('#folderInput','Enter');
  assert.equal((await titles()).length,2);
  await create('新项目','记录下一次讨论的主题。');
  await p.click('#backGallery');
  assert.equal((await titles()).length,3);
  await p.click('#listView');
  await p.screenshot({path:'../.build/notes-list.png'});
  await p.click('#editFolder');await p.click('#removeFolder');
  assert.equal((await titles()).length,4);
  await folder('全部笔记').click();
  assert.equal((await titles()).length,5);
  for(const size of [320,360,420,680]){
    await p.setViewportSize({width:size,height:550});
    for(const mode of ['galleryView','listView']){
      await p.click('#'+mode);
      assert(await p.evaluate(()=>document.body.scrollWidth<=innerWidth),'overflow '+size);
    }
  }
  assert.deepEqual(errors,[]);
  console.log('Notebook split, gallery, folders, drag/reorder, keyboard, reload, narrow layouts passed');
}finally{await ctx.close()}
