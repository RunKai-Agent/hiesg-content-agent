(() => {
  // Apparent solar longitude, sufficient for the 24 seasonal boundaries.
  // Timestamps are UTC instants; display and greetings use Beijing time.
  const terms = [
    ['小寒','xiaohan'],['大寒','dahan'],['立春','lichun'],['雨水','yushui'],['惊蛰','jingzhe'],['春分','chunfen'],
    ['清明','qingming'],['谷雨','guyu'],['立夏','lixia'],['小满','xiaoman'],['芒种','mangzhong'],['夏至','xiazhi'],
    ['小暑','xiaoshu'],['大暑','dashu'],['立秋','liqiu'],['处暑','chushu'],['白露','bailu'],['秋分','qiufen'],
    ['寒露','hanlu'],['霜降','shuangjiang'],['立冬','lidong'],['小雪','xiaoxue'],['大雪','daxue'],['冬至','dongzhi'],
  ];
  const norm = n => ((n % 360) + 360) % 360;
  // 2026 official astronomical calendar, published to the nearest minute
  // in Japan standard time (UTC+09:00):
  // https://eco.mtk.nao.ac.jp/koyomi/yoko/2026/rekiyou262.html
  const calendar2026 = ['01-05T17:23','01-20T10:45','02-04T05:02','02-19T00:52','03-05T22:59','03-20T23:46','04-05T03:40','04-20T10:39','05-05T20:49','05-21T09:37','06-06T00:48','06-21T17:25','07-07T10:57','07-23T04:13','08-07T20:43','08-23T11:19','09-07T23:41','09-23T09:05','10-08T15:29','10-23T18:38','11-07T18:52','11-22T16:23','12-07T11:53','12-22T05:50'];
  const calendar2027 = ['01-05T23:10','01-20T16:30','02-04T10:46','02-19T06:33','03-06T04:40','03-21T05:25','04-05T09:17','04-20T16:18','05-06T02:25','05-21T15:18','06-06T06:26','06-21T23:11','07-07T16:37','07-23T10:05','08-08T02:27','08-23T17:14','09-08T05:28','09-23T15:02','10-08T21:17','10-24T00:33','11-08T00:39','11-22T22:16','12-07T17:38','12-22T11:42'];
  const rad = n => n * Math.PI / 180;
  function longitude(timestamp) {
    const t = ((timestamp / 86400000 + 2440587.5) - 2451545) / 36525;
    const mean = norm(280.46646 + 36000.76983*t + .0003032*t*t);
    const anomaly = norm(357.52911 + 35999.05029*t - .0001537*t*t);
    const center = (1.914602 - .004817*t - .000014*t*t)*Math.sin(rad(anomaly)) + (.019993 - .000101*t)*Math.sin(rad(2*anomaly)) + .000289*Math.sin(rad(3*anomaly));
    return norm(mean + center - .00569 - .00478*Math.sin(rad(125.04 - 1934.136*t)));
  }
  const delta = (actual, target) => ((actual - target + 540) % 360) - 180;
  function yearTerms(year) {
    return terms.map(([name, id], index) => {
      if (year === 2025 && id === 'dongzhi') return { name, id, startsAt: Date.parse('2025-12-22T00:03:00+09:00'), image: `/assets/solar-terms/${id}.jpg` };
      const calendar = year === 2026 ? calendar2026 : year === 2027 ? calendar2027 : null;
      if (calendar) return { name, id, startsAt: Date.parse(`${year}-${calendar[index]}:00+09:00`), image: `/assets/solar-terms/${id}.jpg` };
      const target = norm(285 + 15*index), guess = Date.UTC(year,0,5,12) + index*15.2184*86400000;
      let lo = guess - 4*86400000, hi = guess + 4*86400000;
      for (let i=0; i<38; i++) { const mid=(lo+hi)/2; if (delta(longitude(mid),target)<0) lo=mid; else hi=mid; }
      return { name, id, startsAt: Math.round((lo+hi)/2), image: `/assets/solar-terms/${id}.jpg` };
    });
  }
  function current(now = new Date()) {
    const ms = new Date(now).getTime();
    if (!Number.isFinite(ms)) throw new Error('日期无效');
    const year = new Date(ms).getUTCFullYear();
    const all = [...yearTerms(year-1), ...yearTerms(year), ...yearTerms(year+1)];
    return all.filter(term => term.startsAt <= ms).at(-1);
  }
  window.CJSolarTerms = { terms, yearTerms, current };
})();
