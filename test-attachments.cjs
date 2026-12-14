// lib/attachments.cjs：图片附件落盘（data URL / 远程 URL / 提取）
// 由来（2026-12-01 覆盖审计）：24 个 lib 模块里唯一零测试的模块，且不在 check-version 清单里。
// 这里用「临时文件 + 打桩 fetch」把它钉住，不依赖外网、不污染 data/attachments（用完即删）。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { saveDataUrl, saveRemoteUrl, extractImagePaths, cleanup, DIR, assertPublicAddrs } = require('./lib/attachments.cjs');

let pass = 0, fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra === undefined ? '' : '  → ' + JSON.stringify(extra))); }
};
const created = [];
const track = (p) => { if (p && !String(p).startsWith('[')) created.push(String(p)); return p; };
const cleanupCreated = () => {
  for (const p of created) { try { fs.unlinkSync(p); } catch {} }
};

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAKUlEQVR42mP8z8BQz0AEYBxVSF+FjIyM/6EKGUcV0lchAI1RhfRVCMQEAK0eC9kAAAAASUVORK5CYII=',
  'base64'
);
const pngDataUrl = 'data:image/png;base64,' + PNG.toString('base64');

(async () => {
  try {
    // ---------- ① data URL ----------
    const p1 = track(saveDataUrl(pngDataUrl));
    check('data URL 落盘并返回路径', typeof p1 === 'string' && p1.length > 0);
    check('扩展名按 mime 推断（png）', p1.endsWith('.png'));
    check('路径用正斜杠（Windows 也能被上层当 URL 用）', !p1.includes('\\'));
    check('文件真的存在且字节一致', fs.existsSync(p1) && Buffer.compare(fs.readFileSync(p1), PNG) === 0);
    check('文件名是内容 sha256 前缀（可去重）', /^[0-9a-f]{32}\.png$/.test(path.basename(p1)));

    // 4.5.15：原断言是「新 mtime >= 旧 mtime」，在 /mnt/d（DrvFs）上会**倒退** ——
    // utimes 按秒截断，实测 delta = -491ms，于是这条在 Linux 上永远红。改成与精度无关的做法：
    // 先把 mtime 拨到 1 小时前，再存一次同样内容，必须被推回到"最近"。
    const aged = new Date(Date.now() - 3600e3);
    fs.utimesSync(p1, aged, aged);
    const agedMs = fs.statSync(p1).mtimeMs;
    const p1b = track(saveDataUrl(pngDataUrl));
    check('同样内容再存一次命中同一文件（不重复写）', p1b === p1);
    const refreshedMs = fs.statSync(p1).mtimeMs;
    check('命中时刷新 mtime（避免被 TTL 清理）', refreshedMs - agedMs > 600e3, { agedMs, refreshedMs });

    const jpg = track(saveDataUrl('data:image/jpeg;base64,' + PNG.toString('base64')));
    check('jpeg mime → .jpg', jpg.endsWith('.jpg'));
    const svg = track(saveDataUrl('data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64')));
    check('svg mime → .svg', svg.endsWith('.svg'));
    const bin = track(saveDataUrl('data:application/octet-stream;base64,' + Buffer.from('abc').toString('base64')));
    check('未知 mime → .bin', bin.endsWith('.bin'));
    const plain = track(saveDataUrl('data:text/plain,' + encodeURIComponent('hello')));
    check('非 base64 的 data URL 按 utf8 解码', fs.readFileSync(plain, 'utf8') === 'hello');
    check('非法 data URL 抛错', (() => { try { saveDataUrl('http://x/y.png'); return false; } catch { return true; } })());
    check('空值抛错', (() => { try { saveDataUrl(null); return false; } catch { return true; } })());

    // ---------- ② 远程 URL：SSRF 防线（不打网络） ----------
    const blocked = ['http://127.0.0.1/a.png', 'http://localhost/a.png', 'http://10.1.2.3/a.png',
      'http://192.168.1.5/a.png', 'http://172.16.0.59/a.png', 'http://172.31.255.1/a.png',
      'http://169.254.169.254/latest/meta-data/', 'http://[::1]/a.png', 'http://0.0.0.0/a.png',
      'http://foo.local/a.png', 'http://bar.internal/a.png', 'http://[fd00::1]/a.png'];
    let allBlocked = true, notBlocked = [];
    for (const u of blocked) {
      try { await saveRemoteUrl(u, 1000); allBlocked = false; notBlocked.push(u); } catch {}
    }
    check('私网/环回/链路本地/元数据地址全部拒绝', allBlocked, notBlocked);
    check('非 http(s) 协议拒绝', await saveRemoteUrl('ftp://example.com/a.png').then(() => false).catch(() => true));
    check('非法 URL 抛错', await saveRemoteUrl('not-a-url').then(() => false).catch(() => true));
    check('公网 172.32.x 不被误判为私网（边界）',
      await saveRemoteUrl('http://172.32.0.1/a.png', 300).then(() => 'fetched').catch((e) => (e.message.includes('拒绝抓取内网地址') ? 'wrongly-blocked' : 'passed-guard')) === 'passed-guard');

    // ---------- ③ 远程 URL：成功路径（打桩 fetch，不出网） ----------
    const realFetch = global.fetch;
    try {
      global.fetch = async () => ({ ok: true, status: 200, headers: { get: (k) => (k === 'content-type' ? 'image/png' : (k === 'content-length' ? String(PNG.length) : null)) }, arrayBuffer: async () => PNG.buffer.slice(PNG.byteOffset, PNG.byteOffset + PNG.length) });
      const remote = track(await saveRemoteUrl('http://example.com/logo.png'));
      check('正常下载并落盘', fs.existsSync(remote) && Buffer.compare(fs.readFileSync(remote), PNG) === 0);
      check('远程下载的扩展名来自 content-type', remote.endsWith('.png'));

      global.fetch = async () => ({ ok: false, status: 404, headers: { get: () => null }, arrayBuffer: async () => new ArrayBuffer(0) });
      check('HTTP 非 2xx 抛错并带状态码',
        await saveRemoteUrl('http://example.com/x.png').then(() => false).catch((e) => /HTTP 404/.test(e.message)));

      global.fetch = async () => ({ ok: true, status: 200, headers: { get: (k) => (k === 'content-length' ? String(21 * 1048576) : null) }, arrayBuffer: async () => new ArrayBuffer(0) });
      check('声明体积超上限时提前拒绝',
        await saveRemoteUrl('http://example.com/big.png').then(() => false).catch((e) => /图片过大/.test(e.message)));

      global.fetch = async () => ({ ok: true, status: 200, headers: { get: () => null }, arrayBuffer: async () => new ArrayBuffer(0) });
      check('空响应抛错',
        await saveRemoteUrl('http://example.com/empty.png').then(() => false).catch((e) => /空的/.test(e.message)));
    } finally {
      global.fetch = realFetch;
    }

    // ---------- ③b DNS 层 SSRF（4.0.89）----------
    {
      const dns = require('dns');
      const realLookup = dns.promises.lookup;
      const realFetch2 = global.fetch;
      try {
        // 域名看着正常，但解析到内网 → 必须拒（老的字符串判断挡不住）
        dns.promises.lookup = async () => [{ address: '10.1.2.3', family: 4 }];
        global.fetch = async () => ({ ok: true, status: 200, headers: { get: () => 'image/png' }, arrayBuffer: async () => PNG.buffer });
        check('域名解析到 10.x 被拒', await saveRemoteUrl('http://images.example.com/a.png').then(() => false).catch((e) => /拒绝抓取内网地址/.test(e.message)));
        dns.promises.lookup = async () => [{ address: '93.184.216.34', family: 4 }, { address: '192.168.1.9', family: 4 }];
        check('多 A 记录里含内网也被拒', await saveRemoteUrl('http://mixed.example.com/a.png').then(() => false).catch((e) => /192\.168\.1\.9/.test(e.message)));
        // 4.5.17：云元数据地址（169.254.169.254）—— 这是 SSRF 里最值钱的目标，必须单独钉一条
        dns.promises.lookup = async () => [{ address: '169.254.169.254', family: 4 }];
        check('域名解析到云元数据 169.254.169.254 被拒',
          await saveRemoteUrl('http://metadata.example.com/latest/meta-data/', 300).then(() => false)
            .catch((e) => /拒绝抓取内网地址.*169\.254\.169\.254/.test(e.message)));
        // IPv6 ULA（fc00::/7）同样不能放过
        dns.promises.lookup = async () => [{ address: 'fd00::1', family: 6 }];
        check('域名解析到 IPv6 ULA 被拒',
          await saveRemoteUrl('http://v6.example.com/a.png', 300).then(() => false)
            .catch((e) => /拒绝抓取内网地址/.test(e.message)));
        dns.promises.lookup = async () => { throw new Error('ENOTFOUND'); };
        check('解析失败直接拒（不放任 fetch 自己解析）', await saveRemoteUrl('http://no-such-host.invalid/a.png').then(() => false).catch((e) => /无法解析图片域名/.test(e.message)));
        dns.promises.lookup = async () => [{ address: '93.184.216.34', family: 4 }];
        const good = track(await saveRemoteUrl('http://cdn.example.com/ok.png'));
        check('解析到公网 IP 正常放行', fs.existsSync(good));
      } finally {
        dns.promises.lookup = realLookup;
        global.fetch = realFetch2;
      }
    }

      // ---------- ③c assertPublicAddrs 的注入式回归（4.5.17）----------
    // 这条不碰全局 dns：直接喂假 lookup，钉住「解析结果里出现内网就拒」这条判据。
    // 好处是即使 dns.promises.lookup 的桩失效（Node 改内部实现），这条仍然有效。
    {
      const passThrough = async () => [{ address: '93.184.216.34', family: 4 }];
      const ok = await assertPublicAddrs('cdn.example.com', passThrough).then((a) => a.length === 1).catch(() => false);
      check('注入式：公网解析结果放行', ok);
      const meta = async () => [{ address: '169.254.169.254', family: 4 }];
      const rejected = await assertPublicAddrs('metadata.example.com', meta)
        .then(() => false).catch((e) => /拒绝抓取内网地址/.test(e.message));
      check('注入式：云元数据被拒', rejected);
      const empty = async () => [];
      const noAddr = await assertPublicAddrs('x.example.com', empty)
        .then(() => false).catch((e) => /无法解析图片域名/.test(e.message));
      check('注入式：解析结果为空被拒', noAddr);
      const throws = async () => { throw new Error('ENOTFOUND'); };
      const dnsFail = await assertPublicAddrs('y.example.com', throws)
        .then(() => false).catch((e) => /无法解析图片域名/.test(e.message));
      check('注入式：lookup 抛错也当解析失败', dnsFail);
      // 混合列表里只要有一个内网就必须拒（不能被"第一个是公网"骗过去）
      const mixed2 = async () => [{ address: '93.184.216.34', family: 4 }, { address: 'fd00::1', family: 6 }];
      const mixedRejected = await assertPublicAddrs('z.example.com', mixed2)
        .then(() => false).catch((e) => /拒绝抓取内网地址/.test(e.message));
      check('注入式：混合列表含 ULA 也被拒', mixedRejected);
    }
    // ---------- ③d 真实 DNS 对照（联网用例，默认跳过）----------
    // 注入式用例证明的是"判据逻辑对"；这条证明"真实链路也走同一条判据"。
    // 会真的查 DNS，所以默认不跑；CI/联网环境下设 TRAE2API_LIVE_DNS=1 开启。
    if (process.env.TRAE2API_LIVE_DNS === '1') {
      const dns = require('dns');
      // 用真实 lookup 解析一个确定存在的公网域名
      const pub = await assertPublicAddrs('example.com', dns.promises.lookup).then((a) => a.length > 0).catch(() => false);
      check('真实 DNS：公网域名解析结果放行', pub);
      // 与注入同一地址的结论必须一致（说明两条路径共用同一判据）
      const injectedPub = await assertPublicAddrs('example.com', async () => [{ address: '93.184.216.34', family: 4 }])
        .then((a) => a.length > 0).catch(() => false);
      check('真实 DNS 与注入式对公网域名结论一致', pub === injectedPub);
      // 真实 DNS 下 localhost 必须被拒（解析出 127.0.0.1 / ::1）
      const localRejected = await assertPublicAddrs('localhost', dns.promises.lookup)
        .then(() => false).catch((e) => /拒绝抓取内网地址/.test(e.message));
      check('真实 DNS：localhost 被拒', localRejected);
      // 不存在的域名：两条路径都应抛"无法解析"
      const nx = await assertPublicAddrs('no-such-host-4-5-18.invalid', dns.promises.lookup)
        .then(() => false).catch((e) => /无法解析图片域名/.test(e.message));
      check('真实 DNS：不存在的域名当解析失败', nx);
    } else {
      console.log('  · 联网用例已跳过（设 TRAE2API_LIVE_DNS=1 才跑真实 DNS 对照）');
    }
  // ---------- ④ extractImagePaths ----------
    const parts = [
      { type: 'text', text: '看图' },
      { type: 'image_url', image_url: { url: pngDataUrl } },
      { type: 'image', url: pngDataUrl },
      { type: 'image_url', image_url: pngDataUrl },
      null,
      'string-part',
    ];
    const paths = (await extractImagePaths(parts)).map(track);
    check('只提取 image 部件（text/null/字符串被忽略）', paths.length === 3, paths);
    check('三种写法都落盘成功', paths.every((p) => fs.existsSync(p)));
    check('非数组返回空数组', Array.isArray(await extractImagePaths('not-array')) && (await extractImagePaths(null)).length === 0);

    const bad = await extractImagePaths([{ type: 'image_url', image_url: { url: 'http://127.0.0.1/secret.png' } }]);
    check('取图失败时塞回可读占位而不是抛错', bad.length === 1 && /^\[图片处理失败: /.test(bad[0]), bad);

    // ---------- ④b SSRF 判据矩阵（isPrivateIp，4.5.16 补）----------
  // 变异测试发现：把 IPv6 ULA 或 169.254（云元数据）从判据里删掉，原测试一条都不红。
  const { isPrivateIp } = require('./lib/attachments.cjs');
  const PRIVATE = [
    '127.0.0.1', '10.1.2.3', '169.254.169.254', '192.168.1.10',
    '172.16.0.1', '172.31.255.254', '0.0.0.0', '::1', '::', 'fd00::1', 'fc00:1234::1',
  ];
  for (const ip of PRIVATE) check('SSRF：判定为内网 → ' + ip, isPrivateIp(ip) === true, ip);
  const PUBLIC = [
    '8.8.8.8', '1.1.1.1', '93.184.216.34', '172.32.0.1', '2606:4700:4700::1111',
  ];
  for (const ip of PUBLIC) check('SSRF：判定为公网 → ' + ip, isPrivateIp(ip) === false, ip);
  check('SSRF：空/非法输入按内网处理（保守）', isPrivateIp('') === true && isPrivateIp(null) === true);

  // ---------- ④c cleanup 的 TTL 行为（4.5.16 补：把 TTL 判反也要红）----------
  {
    const stale = path.join(DIR, "zz-test-stale.png");
    const fresh2 = path.join(DIR, "zz-test-fresh.png");
    fs.mkdirSync(DIR, { recursive: true });
    fs.writeFileSync(stale, "old");
    fs.writeFileSync(fresh2, "new");
    const old = new Date(Date.now() - 25 * 3600e3);        // 25 小时 > 24 小时 TTL
    fs.utimesSync(stale, old, old);
    cleanup();
    check('cleanup 删掉超过 TTL 的文件', fs.existsSync(stale) === false, 'stale 还在');
    check('cleanup 保留未过期文件', fs.existsSync(fresh2) === true, 'fresh 被误删');
    try { fs.unlinkSync(fresh2); } catch {}
  }
  // ---------- ⑤ cleanup / DIR ----------
    check('DIR 指向 data/attachments', /data[\\/]attachments$/.test(DIR));
    cleanup();
    check('cleanup 可重复调用不崩', (() => { cleanup(); cleanup(); return true; })());
  } finally {
    cleanupCreated();
  }

  console.log('\n合计 ' + (pass + fail) + ' 项：' + pass + ' 通过，' + fail + ' 失败');
  process.exit(fail ? 1 : 0);
})();
