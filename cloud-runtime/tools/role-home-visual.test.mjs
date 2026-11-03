import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { chromium } from 'playwright';

test('首页头像菜单、时令换图及移动端布局', { timeout: 45000 }, async () => {
  const root=path.resolve('outputs'), src=await readFile('src/server/server.mjs','utf8');
  const transform=src.match(/const versionedHtml = html([\s\S]*?);\s*res\.setHeader/)[1];
  const html=vm.runInNewContext(`html${transform}`,{html:await readFile(path.join(root,'esg-report-static-view.html'),'utf8')});
  const server=createServer(async(req,res)=>{
    const url=new URL(req.url,'http://127.0.0.1');
    if(url.pathname==='/'){res.setHeader('Content-Type','text/html');return res.end(html)}
    if(url.pathname==='/api/auth/login'){res.setHeader('Content-Type','application/json');return res.end(JSON.stringify({ok:true,token:'local-only',user:{id:1,username:'测试用户',role:'client',first_login:false}}))}
    if(url.pathname.startsWith('/api/')){res.setHeader('Content-Type','application/json');return res.end(JSON.stringify({ok:true,data:[]}))}
    try{const f=path.resolve(root,'.'+url.pathname);if(!f.startsWith(root+path.sep))throw Error();res.setHeader('Content-Type',f.endsWith('.css')?'text/css':f.endsWith('.js')?'text/javascript':f.endsWith('.jpg')?'image/jpeg':'image/png');res.end(await readFile(f))}catch{res.statusCode=404;res.end()}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin=`http://127.0.0.1:${server.address().port}`; let browser;
  try{
    browser=await chromium.launch({headless:true,channel:process.env.ESG_TEST_BROWSER_CHANNEL||'chrome'});
    for(const width of [1440,390]){
      const context=await browser.newContext({viewport:{width,height:900}}), page=await context.newPage(), errors=[];
      await page.clock.install({time:new Date('2026-11-02T04:00:00Z')});
      page.on('pageerror',e=>errors.push(e.message));
      await page.route('**/*',route=>route.request().url().startsWith(origin)?route.continue():route.abort());
      await page.goto(origin); await page.locator('[data-open-login]').first().click(); await page.locator('[name=username]').fill('测试用户');await page.locator('[name=password]').fill('test-password');await page.locator('#authButton').click();await page.locator('.role-home').waitFor();
      assert.equal(await page.locator('.home-season-label strong').textContent(),'霜降');
      assert.match(await page.locator('.home-welcome').evaluate(el=>el.style.backgroundImage),/shuangjiang\.jpg/);
      const loaded=await page.evaluate(()=>performance.getEntriesByType('resource').filter(entry=>entry.name.includes('/assets/solar-terms/')).length);
      assert.ok(loaded<=1, '首页初次加载不能请求全部节气图片');
      assert.match(await page.locator('.home-welcome').evaluate(el=>getComputedStyle(el).backgroundSize),/100% 100%/, '横幅图片应覆盖完整区域');
      assert.equal(await page.locator('.home-season-label span').textContent(),'霜染层林色，枫红映远山');
      assert.equal(await page.locator('.home-season-label').evaluate(el=>getComputedStyle(el).backgroundColor),'rgba(0, 0, 0, 0)');
      await page.locator('.home-profile summary').click(); assert.equal(await page.locator('.home-profile[open]').count(),1);assert.equal(await page.getByText('登录账号').count(),1);
      await page.locator('.home-profile summary').click();
      const before=await page.locator('.home-welcome').evaluate(el=>el.style.backgroundImage);await page.locator('#seasonChange').click();const after=await page.locator('.home-welcome').evaluate(el=>el.style.backgroundImage);assert.notEqual(before,after);
      const imageUrl=await page.locator('.home-welcome').evaluate(el=>el.style.backgroundImage.match(/url\("?([^"\)]+)/)[1]); assert.equal((await page.request.get(origin+imageUrl)).status(),200);
      await page.evaluate(async url=>{ const img=new Image(); img.src=url; await img.decode(); }, imageUrl);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);assert.deepEqual(errors,[]);
      if(process.env.ROLE_HOME_SCREENSHOTS)await page.screenshot({path:`${process.env.ROLE_HOME_SCREENSHOTS}/role-home-${width}.png`});
      await context.close();
    }
  } finally {await browser?.close();await new Promise(resolve=>server.close(resolve));}
});
