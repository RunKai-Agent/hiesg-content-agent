import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import vm from 'node:vm';

test('二十四节气按实际时刻切换，跨年不重置', async () => {
  const window={}; vm.runInNewContext(await readFile('outputs/solar-terms.js','utf8'), {window,Date,Math});
  const api=window.CJSolarTerms;
  assert.equal(api.terms.length,24);
  assert.equal(api.current(new Date('2026-02-03T20:01:00Z')).name,'大寒');
  assert.equal(api.current(new Date('2026-02-03T20:02:00Z')).name,'立春');
  assert.equal(api.current(new Date('2026-01-01T00:00:00Z')).name,'冬至');
  assert.equal(api.current(new Date('2026-11-02T00:00:00Z')).name,'霜降');
  const year=api.yearTerms(2026);
  for(let i=0;i<year.length;i++) {
    assert.equal(api.current(new Date(year[i].startsAt)).id,year[i].id,`${year[i].name}开始时对应图片`);
    assert.equal(api.current(new Date(year[i].startsAt-1)).id,i ? year[i-1].id : 'dongzhi',`${year[i].name}之前仍为上一节气`);
  }
  for(const [,id] of api.terms) assert.ok((await stat(`outputs/assets/solar-terms/${id}.jpg`)).size > 10000, `${id} 图片缺失`);
});
