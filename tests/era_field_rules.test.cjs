/*
 * 修改声明（AFPL 第 2(c)(i) 条）：本文件由 Bailuci 新增。
 * 日期：2026-12-21
 * 目的：测试：字段规则（角色卡变量“ERA字段规则”）、afterApply 钩子的改动来源、回滚后键的顺序、Era.getVarsRange
 * 原项目：RockingSisyphus/ERA-EfficientRollbackArchitecture，修改记录见仓库根目录的 更新日志.md
 */
// 运行方式: node --test tests/era_field_rules.test.cjs
'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { create_chat, plain } = require('./chat.cjs');

const T = (tag, value) => `<Variable${tag}>${JSON.stringify(value)}</Variable${tag}>`;
const with_rules = (rules, options = {}) => create_chat({ ...options, character: { ERA字段规则: rules } });
const start = async (c, stat) => {
  c.send('assistant', T('Insert', stat));
  await c.sync();
};
/** 状态与从头重放一致，键的顺序也一致。 */
const same_as_replay = async c => assert.equal(JSON.stringify(c.stat()), JSON.stringify(await c.replay()));

test('每回合：按整楼的总增减限幅，拆成几条写也一样；超出部分不算', async () => {
  const c = with_rules({ '人物.*.好感': { 每回合: [-10, 5] } });
  await start(c, { 人物: { 小明: { 好感: 10 }, 小红: { 好感: 50 } } });
  c.send('assistant', T('Edit', { 人物: { 小明: { 好感: '+=3' } } }) + T('Edit', { 人物: { 小明: { 好感: '+=4' } } }));
  await c.sync();
  assert.equal(c.stat().人物.小明.好感, 15, '3 + 4 只算 5');
  c.send('assistant', T('Edit', { 人物: { 小明: { 好感: 99 }, 小红: { 好感: '-=40' } } }));
  await c.sync();
  assert.deepEqual([c.stat().人物.小明.好感, c.stat().人物.小红.好感], [20, 40], '直接写成大数、降太多同样限幅');
  c.send('assistant', T('Edit', { 人物: { 小明: { 好感: '+=8' } } }) + T('Edit', { 人物: { 小明: { 好感: '-=6' } } }));
  await c.sync();
  assert.equal(c.stat().人物.小明.好感, 22, '按净变化算：+8 -6 = +2，没有超过');
  await same_as_replay(c);
});

test('每回合：先删掉再重新写也绕不过；新人物、开场白不受限；单边不限与 0', async () => {
  const c = with_rules({ '人物.*.好感': { 每回合: 5 }, 声望: { 每回合: [null, 0] } });
  await start(c, { 人物: { 小明: { 好感: 10 } }, 声望: 10 });
  c.send(
    'assistant',
    T('Delete', { 人物: { 小明: { 好感: {} } } }) +
      T('Insert', { 人物: { 小明: { 好感: 90 }, 小刚: { 好感: 60 } } }) +
      T('Edit', { 声望: '+=3' }),
  );
  await c.sync();
  assert.deepEqual([c.stat().人物.小明.好感, c.stat().人物.小刚.好感, c.stat().声望], [15, 60, 10]);
  c.send('assistant', T('Edit', { 声望: '-=9' }));
  await c.sync();
  assert.equal(c.stat().声望, 1, '下降不限');
  await same_as_replay(c);
});

test('每回合：界面、工具、钩子、玩家消息的写入不受限，也不占 AI 的额度', async () => {
  const tool = { description: '送礼', handler: () => ({ operations: [{ edit: { 好感: '+=20' } }] }) };
  const c = with_rules(
    { 好感: { 每回合: 5 } },
    {
      tools: [['送礼', tool]],
      hooks: [['每楼加一', ctx => void (ctx.stat.好感 += 1)]],
    },
  );
  await start(c, { 好感: 0 });
  assert.equal(c.stat().好感, 1);
  c.send('assistant', `${T('Edit', { 好感: '+=9' })}<EraFCall name="送礼">{}</EraFCall>`);
  await c.sync();
  assert.equal(c.stat().好感, 1 + 5 + 20 + 1);
  await c.push_op(1, { type: 'edit', data: { 好感: '+=100' } });
  await c.sync();
  assert.equal(c.stat().好感, 127, '界面写入的 100 全部生效');
  await c.push_text(1, T('Edit', { 好感: '+=30' }));
  await c.sync();
  assert.equal(c.stat().好感, 157, 'Era.applyText 提交的文本也是界面写的');
  c.send('user', T('Edit', { 好感: '-=100' }));
  c.send('assistant', '好');
  await c.sync();
  assert.equal(c.stat().好感, 58, '玩家消息里的指令不限');
  await same_as_replay(c);
});

test('只写一次：空着时可以写，写下之后 AI 改不了、删不掉；界面能改；整个人物可以删', async () => {
  const c = with_rules({ '人物.*.初见': { 只写一次: true } });
  await start(c, { 人物: { 小明: { 初见: '', 好感: 1 }, 小红: { 初见: '春天', 好感: 1 } } });
  c.send('assistant', T('Edit', { 人物: { 小明: { 初见: '第三天' }, 小红: { 初见: '昨天', 好感: 2 } } }));
  await c.sync();
  assert.deepEqual(plain(c.stat().人物), { 小明: { 初见: '第三天', 好感: 1 }, 小红: { 初见: '春天', 好感: 2 } });
  c.send('assistant', T('Delete', { 人物: { 小明: { 初见: {} } } }));
  await c.sync();
  assert.equal(c.stat().人物.小明.初见, '第三天');
  await c.push_op(2, { type: 'edit', data: { 人物: { 小明: { 初见: '更正' } } } });
  await c.sync();
  assert.equal(c.stat().人物.小明.初见, '更正');
  c.send('assistant', T('Delete', { 人物: { 小明: {} } }));
  await c.sync();
  assert.equal(c.stat().人物.小明, undefined);
  await same_as_replay(c);
});

test('最多保留、用完删除：对象与数组；受 necessary 保护的不删', async () => {
  const c = with_rules(
    { 流水: { 最多保留: 2 }, 见闻: { 最多保留: 2 }, '背包.*': { 用完删除: '数量' }, '零钱.*': { 用完删除: true } },
    { settings: { 数组内保留对象: true } },
  );
  await start(c, {
    流水: ['一', '二'],
    见闻: { 甲: 1, 乙: 2 },
    背包: { 剑: { 数量: 1 }, 药: { 数量: 2 }, 信物: { 数量: 1, $meta: { necessary: 'self' } } },
    零钱: { 铜: 5, 银: 1 },
  });
  c.send(
    'assistant',
    `<VariablePatch>${JSON.stringify([
      { op: 'insert', path: '/流水/-', value: '三' },
      { op: 'insert', path: '/见闻/丙', value: 3 },
    ])}</VariablePatch>` +
      T('Edit', { 背包: { 剑: { 数量: '-=1' }, 药: { 数量: '-=1' }, 信物: { 数量: 0 } }, 零钱: { 银: 0 } }),
  );
  await c.sync();
  const stat = plain(c.stat());
  assert.deepEqual(stat.流水, ['二', '三']);
  assert.deepEqual(stat.见闻, { 乙: 2, 丙: 3 });
  assert.deepEqual(Object.keys(stat.背包), ['药', '信物']);
  assert.deepEqual(stat.零钱, { 铜: 5 });
  await same_as_replay(c);
  // 滑动后全部复原，顺序也不变
  c.swipe_new(1, '什么也没发生');
  await c.sync();
  assert.deepEqual(Object.keys(c.stat().背包), ['剑', '药', '信物']);
  assert.deepEqual(Object.keys(c.stat().见闻), ['甲', '乙']);
  await same_as_replay(c);
});

test('自动计算：同层优先、可互相引用、AI 改不了；算不出来时保持原值并报告；不能掷骰', async () => {
  const c = with_rules({
    '人物.*.生命上限': { 自动计算: '60 + 等级 * 10' },
    '人物.*.战力': { 自动计算: 'floor(生命上限 / 7) + 世界.加成' },
    坏的: { 自动计算: '不存在的变量 + 1' },
    骰: { 自动计算: 'roll(1, 6)' },
  });
  await start(c, { 等级: 99, 世界: { 加成: 1 }, 人物: { 小明: { 等级: 2 } }, 坏的: 7, 骰: 3 });
  assert.deepEqual(plain(c.stat().人物.小明), { 等级: 2, 生命上限: 80, 战力: 12 });
  c.send('assistant', T('Edit', { 人物: { 小明: { 等级: 3, 生命上限: 9999 } } }));
  await c.sync();
  assert.deepEqual(plain(c.stat().人物.小明), { 等级: 3, 生命上限: 90, 战力: 13 });
  assert.deepEqual([c.stat().坏的, c.stat().骰], [7, 3]);
  const { ApplyVarChangeForMessage } = c.host.load_src('core/crud/patcher');
  const { ruleProblems } = await ApplyVarChangeForMessage(
    { message_id: 9, role: 'assistant', mes: '' },
    c.stat(),
    c.meta(),
    {},
    'mk',
  );
  assert.equal(ruleProblems.length, 2);
  assert.match(ruleProblems.join('\n'), /不存在的变量/);
  assert.match(ruleProblems.join('\n'), /不能用随机数/);
  await same_as_replay(c);
});

test('旧聊天：卡更新加上规则后，从下一楼起生效；没有规则时日志与以前相同', async () => {
  const c = create_chat({ legacy: true });
  await start(c, { 好感: 0 });
  c.send('assistant', T('Edit', { 好感: '+=50' }));
  await c.sync();
  assert.equal(c.stat().好感, 50);
  assert.ok(!JSON.stringify(c.meta().EditLogs).includes('字段规则'));
  c.others.character = { ERA字段规则: { 好感: { 每回合: 5 } } };
  c.send('assistant', T('Edit', { 好感: '+=50' }));
  await c.sync();
  assert.equal(c.stat().好感, 55, '之前的楼层不变，新的一楼受限');
});

test('规则写法有误：说明哪里错了，其余规则照常生效；给模型的说明', () => {
  const c = create_chat();
  const { parseFieldRules, describeFieldRules } = c.host.load_src('core/field_rules');
  const { rules, problems } = parseFieldRules({
    好感: { 每回合: 5, 每天: 3 },
    '背包.*': { 用完删除: '数量' },
    'x.*': { 自动计算: '1' },
    y: { 最多保留: 0 },
    z: 5,
    $meta: { 只写一次: true },
    q: { 每回合: [5, 10] },
    名字: { 只写一次: true },
    流水: { 最多保留: 20 },
    上限: { 自动计算: '60 + 等级' },
    体力: { 每回合: [-3, null] },
  });
  assert.deepEqual(plain(rules.map(rule => rule.pattern)), ['好感', '背包.*', '名字', '流水', '上限', '体力']);
  assert.equal(problems.length, 6);
  assert.match(problems.join('\n'), /不认识的规则“每天”/);
  assert.deepEqual(plain(describeFieldRules(rules)), [
    '好感：一回合最多增加 5、最多减少 5，超出的部分不算',
    '背包.*：数量减到 0 时自动移除，不用另外删除',
    '名字：写下之后不能再改',
    '流水：只保留最近 20 条，更早的自动移除',
    '上限：自动计算（60 + 等级），不要修改',
    '体力：一回合最多减少 3，超出的部分不算',
  ]);
  assert.deepEqual(plain(parseFieldRules(undefined)), { rules: [], problems: [] });
  assert.equal(parseFieldRules([1]).problems.length, 1);
});

test('{{ERA-schema}} 与更新提示词里附上字段规则；没有规则时不变', () => {
  const c = with_rules({ 好感: { 每回合: 5 } });
  const { describeStructure } = c.host.load_src('extra/describe');
  assert.match(describeStructure(), /^字段规则.*\n- 好感：一回合最多增加 5/);
  assert.equal(create_chat().host.load_src('extra/describe').describeStructure(), '');
});

test('钩子的 changes、changedBy、toolResults：能分清是谁改的，工具有没有成功', async () => {
  const seen = [];
  const c = with_rules(
    { 上限: { 自动计算: '等级 * 10' } },
    {
      tools: [
        ['升级', { description: '升级', handler: () => ({ operations: [{ edit: { 等级: '+=1' } }], result: '升了' }) }],
        [
          '失败',
          {
            description: '失败',
            handler() {
              throw new Error('次数用完');
            },
          },
        ],
      ],
      hooks: [
        ['先', ctx => void (ctx.stat.计数 = (ctx.stat.计数 ?? 0) + 1), 0],
        [
          '看',
          ctx => {
            seen.push({
              好感: ctx.changedBy('人物.小明.好感'),
              小明: ctx.changedBy(['人物', '小明']),
              小红: ctx.changedBy('人物.小红'),
              等级: ctx.changedBy('等级'),
              上限: ctx.changedBy('上限'),
              计数: ctx.changedBy('计数'),
              tools: ctx.toolResults.map(call => [call.name, call.ok]),
              first: ctx.changes[0],
            });
          },
          1,
        ],
      ],
    },
  );
  await start(c, { 人物: { 小明: { 好感: 1 }, 小红: { 好感: 1 } }, 等级: 1 });
  c.send(
    'assistant',
    `${T('Edit', { 人物: { 小明: { 好感: 5 } } })}<EraFCall name="升级">{}</EraFCall><EraFCall name="失败">{}</EraFCall>`,
  );
  await c.push_op(0, { type: 'edit', data: { 等级: 1 } });
  await c.sync();
  assert.deepEqual(plain(seen.at(-1)), {
    好感: ['text'],
    小明: ['text'],
    小红: [],
    等级: ['tool'],
    上限: ['rule'],
    计数: ['hook'],
    tools: [
      ['升级', true],
      ['失败', false],
    ],
    first: { path: ['人物', '小明', '好感'], op: 'update', old: 1, value: 5, origin: 'text' },
  });
  await c.push_op(1, { type: 'edit', data: { 人物: { 小红: { 好感: 9 } } } });
  await c.sync();
  assert.deepEqual(plain(seen.at(-1)).小红, ['api']);
});

test('回滚后键的顺序：删除、钩子删除、schema 去掉的键都放回原来的位置', async () => {
  const c = create_chat();
  await start(c, { 背包: { 剑: 1, 盾: 2, 药: 3 }, 金币: 1 });
  c.send('assistant', T('Delete', { 背包: { 剑: {}, 盾: {} } }) + T('Insert', { 背包: { 弓: 4 } }));
  await c.sync();
  assert.deepEqual(Object.keys(c.stat().背包), ['药', '弓']);
  c.swipe_new(1, '没有指令');
  await c.sync();
  assert.deepEqual(Object.keys(c.stat().背包), ['剑', '盾', '药']);
  await same_as_replay(c);
  // 旧日志没有位置时照旧写回，不出错
  const { applyRollback } = c.host.load_src('core/timetravel');
  assert.deepEqual(plain(applyRollback({ b: 1 }, [{ op: 'delete', path: 'a', value_old: 2 }])), { b: 1, a: 2 });
});

test('Era.getVarsRange：与逐楼 getVarsAt 相同；可以只取一部分；范围与错误', async () => {
  const c = create_chat({ globals: { initializeGlobal() {} } });
  await start(c, { 金币: 0, $meta: { updatable: true } });
  for (let i = 0; i < 4; i++) {
    c.send('user', '话');
    c.send('assistant', T('Edit', { 金币: '+=1' }));
  }
  await c.sync(true);
  const { Era } = c.host.load_src('api/global');
  const all = plain(await Era.getVarsRange());
  assert.equal(all.length, 9);
  for (const item of all) assert.deepEqual(item, plain(await Era.getVarsAt(item.message_id)));
  assert.deepEqual(plain(await Era.getVarsRange(2, -1, floor => floor.statWithoutMeta.金币)), [1, 1, 2, 2, 3, 3, 4]);
  assert.deepEqual(plain(await Era.getVarsRange(3, 1)), []);
  await assert.rejects(Era.getVarsRange(0, 99), /不存在/);
  // 刚换了 swipe、还没同步的楼层不给旧内容的结果
  c.swipe_new(8, T('Edit', { 金币: 100 }));
  assert.equal((await Era.getVarsRange()).length, 8);
});
