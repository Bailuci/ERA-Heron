/*
 * 修改声明（AFPL 第 2(c)(i) 条）：本文件由 Bailuci 新增。
 * 日期：2026-12-07
 * 目的：测试：检查更新（改写导入地址、脚本名去版本号、截取更新日志、查询最新版本）
 * 原项目：RockingSisyphus/ERA-EfficientRollbackArchitecture，修改记录见仓库根目录的 更新日志.md
 */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { create_host } = require('./host.cjs');

const VERSION = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../package.json'), 'utf8')).version;
const load = () => create_host().load_src('ui/update');
const LINE = v => `import 'https://testingcf.jsdelivr.net/gh/Bailuci/ERA-Heron@v${v}/artifact/bundle.js';`;

test('改写导入地址：只换版本号，域名和其余内容不动；不是固定版本的写法返回 null', () => {
  const { rewriteImport, importHost } = load();
  assert.equal(rewriteImport(LINE('2.0.11'), '2.0.13'), LINE('2.0.13'));
  const fastly = "// 注释\nimport 'https://fastly.jsdelivr.net/gh/Bailuci/ERA-Heron@2.0.1/artifact/bundle.js';\n";
  assert.equal(
    rewriteImport(fastly, '2.1.0'),
    "// 注释\nimport 'https://fastly.jsdelivr.net/gh/Bailuci/ERA-Heron@v2.1.0/artifact/bundle.js';\n",
  );
  assert.equal(importHost(fastly), 'fastly.jsdelivr.net');
  assert.equal(importHost('(function(){})()'), null);
  assert.equal(
    rewriteImport("import 'https://cdn.jsdelivr.net/gh/Bailuci/ERA-Heron@main/artifact/bundle.js';", '2.1.0'),
    null,
  );
  assert.equal(rewriteImport('(function(){ /* 粘贴的全文 */ })()', '2.1.0'), null);
  assert.equal(rewriteImport(LINE('2.0.11'), '不是版本号'), null);
  // 别人的仓库不动
  assert.equal(
    rewriteImport("import 'https://cdn.jsdelivr.net/gh/Other/ERA-Heron@v1.0.0/artifact/bundle.js';", '2.1.0'),
    null,
  );
});

test('脚本名：带版本号的改成 ERA-Heron，别的名字不动', () => {
  const { cleanScriptName } = load();
  assert.equal(cleanScriptName('ERA-Heron 2.0.12'), 'ERA-Heron');
  assert.equal(cleanScriptName('ERA-Heron v2.0.12'), 'ERA-Heron');
  assert.equal(cleanScriptName('ERA-Heron'), 'ERA-Heron');
  assert.equal(cleanScriptName('我的 ERA'), '我的 ERA');
  assert.equal(cleanScriptName('ERA-Heron 2.0.12 测试'), 'ERA-Heron 2.0.12 测试');
});

test('更新日志：只取比当前新、不超过目标版本的各节', () => {
  const { changelogBetween, plainChangelog } = load();
  const md = [
    '# 更新日志',
    '说明文字',
    '## 2.1.0 · 2026-12-09',
    '### 新功能',
    '- **甲**：`a`',
    '## 2.0.13 · 2026-12-08',
    '- 乙',
    '## 2.0.12 · 2026-12-07',
    '- 丙',
    '## 2.0.11 · 2026-12-03',
    '- 丁',
  ].join('\r\n');
  const between = changelogBetween(md, '2.0.11', '2.0.13');
  assert.equal(between, '## 2.0.13 · 2026-12-08\n- 乙\n\n## 2.0.12 · 2026-12-07\n- 丙');
  assert.equal(changelogBetween(md, '2.0.13', '2.0.13'), '');
  assert.equal(changelogBetween('', '2.0.11', '2.0.13'), '');
  assert.equal(plainChangelog(changelogBetween(md, '2.0.13', '2.1.0')), '2.1.0 · 2026-12-09\n【新功能】\n· 甲：a');
});

/** 用假的 fetch 运行 checkUpdate：routes 把网址映射成响应。 */
async function check(routes, prefer) {
  const host = create_host();
  const calls = [];
  // 浏览器里有、测试用的 vm 环境里没有的全局对象
  Object.assign(host.context, { AbortController, URL });
  host.context.fetch = async (url, init = {}) => {
    calls.push(`${init.method ?? 'GET'} ${url}`);
    const hit = Object.entries(routes).find(([key]) => url.includes(key));
    if (!hit) throw new Error('网络不通');
    const body = hit[1];
    if (body === 404) return { ok: false, status: 404 };
    return { ok: true, status: 200, json: async () => body, text: async () => String(body) };
  };
  const { checkUpdate } = host.load_src('ui/update');
  return { result: await checkUpdate(prefer).catch(error => error), calls };
}

test('检查更新：没有新版本、有新版本、新版本还下载不到、网络不通', async () => {
  const same = await check({ 'data.jsdelivr.com': { version: VERSION } });
  assert.equal(same.result.hasUpdate, false);
  assert.equal(same.result.latest, VERSION);

  const newer = await check(
    {
      'data.jsdelivr.com': { version: '99.0.0' },
      '@v99.0.0/artifact/bundle.js': 'ok',
      '@v99.0.0/': `## 99.0.0 · 2099-01-01\n- 新东西\n## ${VERSION} · 2026-12-07\n- 旧的`,
    },
    'fastly.jsdelivr.net',
  );
  assert.equal(newer.result.hasUpdate, true);
  assert.equal(newer.result.latest, '99.0.0');
  assert.equal(newer.result.host, 'fastly.jsdelivr.net', '优先用脚本当前的域名');
  assert.equal(newer.result.notes, '99.0.0 · 2099-01-01\n· 新东西');
  assert.ok(newer.calls.some(call => call.startsWith('HEAD ') && call.includes('@v99.0.0/artifact/bundle.js')));

  // 查询接口不通时读主分支的 package.json；标签还没打好（bundle 404）当作没有更新
  const pending = await check({ '@main/package.json': { version: '99.0.0' }, '@v99.0.0/artifact/bundle.js': 404 });
  assert.equal(pending.result.hasUpdate, false);
  assert.equal(pending.result.latest, VERSION);

  const offline = await check({});
  assert.ok(offline.result instanceof Error || /检查更新失败/.test(String(offline.result?.message)));
  assert.match(String(offline.result.message), /检查更新失败/);
});
