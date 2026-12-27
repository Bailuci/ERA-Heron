/*
 * 修改声明（AFPL 第 2(c)(i) 条）：本文件由 Bailuci 新增。日期：2026-11-27。
 * 目的：测试正文前规划（路线图 1.8-3）
 *       2026-11-27 主生成的条目过滤器只在主生成期间运行；带粘性或冷却的条目只能排除；输入框有文字时不回退读取旧的规划摘要
 *       2026-11-27 规划请求的头部提示词、预设、流式、附带角色信息与请求记录
 *       2026-11-27 主生成还要求酒馆正处于生成中
 *       2026-11-28 发送拦截与 swipe、规划块里的 ERA 标签、规划提示词不重复
 *       2026-11-29 酒馆助手 generate() 发起的生成运行条目过滤器
 *       2026-11-30 带规划的这一轮玩家消息放进分步更新的“最新剧情”
 *       2026-12-03 generate() 发起的主生成：过滤器的匹配文本包括本回合的玩家输入
 *       2026-12-10 重新规划的本次补充要求
 *       2026-12-27 同一次加载里每个条目收到同一个 ctx；Era.markStoryGeneration 标明的 generateRaw
 */
// 运行方式: node --test tests/era_plan.test.cjs
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { create_chat, plain } = require('./chat.cjs');

const T = (tag, value) => `<Variable${tag}>${JSON.stringify(value)}</Variable${tag}>`;
const entry = (name, content, extra = {}) => ({
  name,
  content,
  enabled: true,
  strategy: { type: 'constant', keys: [], keys_secondary: { logic: 'and_any', keys: [] } },
  position: { order: 100 },
  ...extra,
});

function create_env({ entries = [entry('[era_plan]检定规则', '攻击时掷 d20，大于 10 命中')], ...options } = {}) {
  const worldbooks = { 主书: entries };
  const env = create_chat({
    ...options,
    globals: {
      SillyTavern: { name1: 'User', name2: 'Char', characterId: 'c', characters: {}, getCurrentChatId: () => 'chat' },
      getCharWorldbookNames: () => ({ primary: '主书', additional: [] }),
      getGlobalWorldbookNames: () => [],
      getChatWorldbookName: () => null,
      getWorldbook: async name => worldbooks[name] ?? [],
      substitudeMacros: text => text,
      formatAsTavernRegexedString: text => text,
      eventOn: () => ({ stop() {} }),
      eventEmit: () => {},
      toastr: { warning() {}, error() {}, info() {}, success() {} },
      initializeGlobal: () => {},
      setTimeout,
      clearTimeout,
      $: () => {},
      ...options.globals,
    },
  });
  return { ...env, load: env.host.load_src };
}

const CONFIG = { 聊天楼层数: 2, 重试次数: 1, 备用接口: [], 附加要求: '', EJS预处理: '关闭' };

/** 依次返回给定的输出，记下每次收到的提示词。 */
const scripted = outputs => {
  const calls = [];
  return {
    calls,
    deps: {
      generate: async prompts => {
        calls.push(prompts);
        const next = outputs[Math.min(calls.length - 1, outputs.length - 1)];
        if (next instanceof Error) throw next;
        return next;
      },
      sleep: async () => {},
    },
  };
};

async function setup(options) {
  const env = create_env(options);
  env.send('assistant', `开场${T('Insert', { 敌人: { 生命: 10 }, 主角: { 体力: 5 } })}`);
  await env.sync();
  return env;
}

test('规划：提示词含规划规则、当前变量、玩家行动和预掷的骰子；结果是摘要加指令块', async () => {
  const env = await setup();
  const { runPlan } = env.load('extra/plan');
  const output = `<VariableThink>掷 d20</VariableThink><PlanSummary>攻击命中，敌人受到 4 点伤害</PlanSummary>${T('Edit', { 敌人: { 生命: 6 } })}`;
  const { calls, deps } = scripted([output]);
  const result = await runPlan(
    '我挥剑砍向敌人',
    env.chat.map((m, i) => ({ message_id: i, ...m })),
    CONFIG,
    deps,
    { aborted: false },
  );
  assert.equal(result.status, 'done');
  assert.equal(result.summary, '攻击命中，敌人受到 4 点伤害');
  assert.equal(result.blocks, T('Edit', { 敌人: { 生命: 6 } }));
  const text = calls[0].map(p => p.content).join('\n');
  assert.match(text, /攻击时掷 d20/);
  assert.match(text, /"生命":10/);
  assert.match(text, /<玩家这一轮的行动>\n我挥剑砍向敌人/);
  assert.match(text, /<可用的骰子>d20=\d+，d100=\d+/);
});

test('规划：输出有问题时带着问题重试；$expr、工具调用、缺摘要、试算失败都算问题', async () => {
  const env = await setup();
  const { runPlan } = env.load('extra/plan');
  const bad = [
    `<PlanSummary>x</PlanSummary>${T('Edit', { 敌人: { 生命: { $expr: '敌人.生命 - 4' } } })}`,
    `<PlanSummary>x</PlanSummary><EraFCall name="攻击">{}</EraFCall>${T('Edit', { 敌人: { 生命: 1 } })}`,
    T('Edit', { 敌人: { 生命: 6 } }),
    `<PlanSummary>x</PlanSummary>${T('Edit', { 不存在: { a: 1 } })}`,
  ];
  for (const output of bad) {
    const { calls, deps } = scripted([output, `<PlanSummary>好</PlanSummary>${T('Edit', { 敌人: { 生命: 6 } })}`]);
    const result = await runPlan('攻击', [], CONFIG, deps, { aborted: false });
    assert.equal(result.status, 'done', output);
    assert.equal(calls.length, 2, output);
    assert.match(calls[1].at(-1).content, /问题/);
  }
});

test('规划：不需要结算时返回 no_change；没有 [era_plan] 条目时不请求；一直失败时返回 failed', async () => {
  const env = await setup();
  const { runPlan } = env.load('extra/plan');
  let { calls, deps } = scripted(['<VariableThink>无需规划</VariableThink>']);
  assert.equal((await runPlan('看看四周', [], CONFIG, deps, { aborted: false })).status, 'no_change');

  const none = await setup({ entries: [entry('[era_update]规则', '更新规则')] });
  ({ calls, deps } = scripted(['x']));
  assert.equal(
    (await none.load('extra/plan').runPlan('攻击', [], CONFIG, deps, { aborted: false })).status,
    'no_entries',
  );
  assert.equal(calls.length, 0);

  ({ calls, deps } = scripted([Object.assign(new Error('Unauthorized'), {})]));
  const failed = await runPlan('攻击', [], CONFIG, deps, { aborted: false });
  assert.equal(failed.status, 'failed');
  assert.equal(calls.length, 1, '鉴权错误不重试');
  assert.match(failed.problems[0], /Unauthorized/);
});

test('规划块：追加在玩家消息里，发送时执行（不执行钩子），重算不变；滑动 AI 回复时复用', async () => {
  // 纯函数钩子：每个 AI 楼加一；玩家楼（含规划块）不执行钩子
  const env = await setup({ hooks: [['计数', ctx => void (ctx.stat.计数 = (ctx.old_stat.计数 ?? 0) + 1)]] });
  const { appendPlanBlock, readPlanSummary, stripPlanBlock } = env.load('extra/plan');
  const text = appendPlanBlock('我挥剑砍向敌人', '命中，造成 4 点伤害', T('Edit', { 敌人: { 生命: 6 } }));
  assert.equal(
    text,
    `我挥剑砍向敌人\n<era_plan>\n<PlanSummary>命中，造成 4 点伤害</PlanSummary>\n${T('Edit', { 敌人: { 生命: 6 } })}\n</era_plan>`,
  );
  assert.equal(readPlanSummary(text), '命中，造成 4 点伤害');
  assert.equal(stripPlanBlock(text), '我挥剑砍向敌人');
  assert.equal(appendPlanBlock(text, '', ''), '我挥剑砍向敌人', '空结果只去掉原有的规划');
  env.send('user', text);
  env.send('assistant', '你一剑命中。');
  await env.sync();
  assert.equal(env.stat().敌人.生命, 6);
  assert.equal(env.stat().计数, 2);
  env.swipe_new(2, '敌人踉跄后退。');
  await env.sync(true);
  assert.equal(env.stat().敌人.生命, 6);
  assert.deepEqual(plain(await env.replay()), plain(env.stat()));
});

test('规划块：新聊天设置了指令外层标签时，指令包在外层标签里', async () => {
  const env = create_env({ settings: { 指令外层标签: 'ERA_Update' } });
  env.send('assistant', `开场<ERA_Update>${T('Insert', { 敌人: { 生命: 10 } })}</ERA_Update>`);
  await env.sync();
  const { appendPlanBlock } = env.load('extra/plan');
  const text = appendPlanBlock('攻击', '命中', T('Edit', { 敌人: { 生命: 6 } }));
  assert.match(text, /<era_plan>\n<PlanSummary>命中<\/PlanSummary>\n<ERA_Update>\n<VariableEdit>/);
  env.send('user', text);
  await env.sync();
  assert.equal(env.stat().敌人.生命, 6);
});

test('规划块：数据隐藏正则整块隐藏；更新模型在聊天里只看到摘要，并被告知已经执行的规划指令', async () => {
  const env = await setup();
  const { HIDE_ERA_DATA_REGEX } = env.load('initer/manual/regex_objects/hide_era_data');
  const [, body, flags] = /^\/(.*)\/([a-z]*)$/s.exec(HIDE_ERA_DATA_REGEX.find_regex);
  const { appendPlanBlock } = env.load('extra/plan');
  const text = appendPlanBlock('攻击', '命中', T('Edit', { 敌人: { 生命: 6 } }));
  assert.equal(text.replace(new RegExp(body, flags), ''), '攻击\n');
  const { stripCommandBlocks } = env.load('utils/message');
  assert.equal(stripCommandBlocks(text).trim(), '攻击');
  const { buildExtraPrompts: build0, readSettledPlan } = env.load('extra/prompt');
  const build = messages =>
    build0({
      messages,
      entries: [{ name: '[era_update]规则', content: '规则', order: 0, group: '' }],
      group: '',
      stat: env.stat(),
      executed: '',
      config: { 聊天楼层数: 4, 附加要求: '' },
    });
  const last = prompts => prompts[prompts.length - 1].content;
  const prompts = build([
    { message_id: 0, role: 'user', mes: text },
    { message_id: 1, role: 'assistant', mes: '你一剑命中。' },
  ]);
  const all = prompts.map(p => p.content).join('\n');
  assert.match(all, /攻击\n（本轮已结算：命中）/);
  assert.doesNotMatch(all, /PlanSummary/);
  // 剧情是照着规划结果写的：必须把已执行的规划指令列出来并要求不要重复，否则同一个结果会被算两次
  const tail = last(prompts);
  assert.ok(tail.includes(`<本轮已结算>\n结算结果：命中\n${T('Edit', { 敌人: { 生命: 6 } })}\n</本轮已结算>`));
  assert.match(tail, /已经计入当前变量[^\n]*不要把这些变化再输出一遍/);
  assert.ok(tail.indexOf('<最新剧情>') < tail.indexOf('<本轮已结算>'));
  // 这一轮的玩家消息在“最新剧情”的玩家行动里（带着结算摘要）；只排除已结算的部分，玩家行动里另外发生的变化照常更新
  assert.match(
    tail,
    /<最新剧情>\n<玩家的行动>\n攻击\n（本轮已结算：命中）\n<\/玩家的行动>\n<回复>\n你一剑命中。\n<\/回复>/,
  );
  assert.match(tail, /只更新玩家行动和回复里另外发生的变化/);
  assert.doesNotMatch(all.split('<最新剧情>')[0], /攻击/, '不在之前的剧情里');

  // 没有规划、规划属于更早的一轮时不出现
  assert.ok(!last(build([{ message_id: 0, role: 'assistant', mes: '开场' }])).includes('<本轮已结算>'));
  const later = build([
    { message_id: 0, role: 'user', mes: text },
    { message_id: 1, role: 'assistant', mes: '你一剑命中。' },
    { message_id: 2, role: 'user', mes: '继续前进' },
    { message_id: 3, role: 'assistant', mes: '你走进了森林。' },
  ]);
  assert.ok(!last(later).includes('<本轮已结算>'));
  assert.equal(
    readSettledPlan([
      { role: 'user', mes: '只有正文' },
      { role: 'assistant', mes: 'x' },
    ]),
    '',
  );
});

test('[era_plan] 条目不发给剧情模型和更新模型；[era_both] 两边都发', async () => {
  const env = create_env({
    entries: [
      entry('[era_plan]检定', '规划规则'),
      entry('[era_both]设定', '共享设定'),
      entry('[era_update]更新', '更新规则'),
      entry('普通条目', '剧情'),
    ],
  });
  const { collectExtraEntries } = env.load('extra/prompt');
  const names = async purpose => (await collectExtraEntries('', { purpose })).map(e => e.name);
  assert.deepEqual(plain(await names('plan')), ['[era_plan]检定', '[era_both]设定']);
  assert.deepEqual(plain(await names('extra')), ['[era_both]设定', '[era_update]更新']);
});

/** 假页面：输入框、发送按钮与捕获阶段的监听器。返回模拟点击发送的函数。 */
function fake_page() {
  const listeners = {};
  const state = { text: '', sent: [] };
  const page = {
    addEventListener: (type, fn) => (listeners[type] = fn),
    removeEventListener: () => {},
    document: { querySelector: () => ({ click: () => click(true) }) },
  };
  const $ = selector => ({
    val: value => {
      if (value === undefined) return selector === '#send_textarea' ? state.text : '';
      state.text = value;
      return { trigger() {} };
    },
  });
  // 发送按钮被点击：拦截器放行（passing）时记为一次真正的发送
  function click(programmatic = false) {
    let blocked = false;
    listeners.click({
      target: { closest: selector => selector === '#send_but' },
      preventDefault: () => (blocked = true),
      stopImmediatePropagation() {},
    });
    if (!blocked) state.sent.push({ text: state.text, programmatic });
  }
  return { page, $, state, click };
}

test('发送拦截：开启规划时先规划，把结果写进输入框再发送；规划返回 null 时不发送；规划期间改了文字不发送', async () => {
  for (const scenario of ['done', 'cancel', 'edited']) {
    const { page, $, state, click } = fake_page();
    const env = create_env({ globals: { window: { parent: page }, $, builtin: { duringGenerating: () => false } } });
    env.host.context.SillyTavern.chat = [];
    const { installSendGuard } = env.load('extra/send_guard');
    installSendGuard({
      shouldHold: () => false,
      wait: async () => true,
      shouldPlan: text => text !== '',
      plan: async text => {
        if (scenario === 'edited') state.text = '改了';
        return scenario === 'cancel' ? null : `${text}<era_plan>x</era_plan>`;
      },
    });
    state.text = '攻击';
    click();
    assert.equal(state.sent.length, 0, '先拦下');
    await new Promise(resolve => setTimeout(resolve, 120));
    if (scenario === 'done') {
      assert.deepEqual(state.sent, [{ text: '攻击<era_plan>x</era_plan>', programmatic: true }]);
    } else {
      assert.deepEqual(state.sent, [], scenario);
    }
  }
});

test('发送拦截：斜杠命令、不需要规划也不需要等待时直接放行', async () => {
  const { page, $, state, click } = fake_page();
  const env = create_env({ globals: { window: { parent: page }, $, builtin: { duringGenerating: () => false } } });
  const { installSendGuard } = env.load('extra/send_guard');
  let planned = 0;
  installSendGuard({
    shouldHold: () => false,
    wait: async () => true,
    shouldPlan: () => true,
    plan: async () => void planned++,
  });
  state.text = '/echo hi';
  click();
  assert.equal(state.sent.length, 1);
  assert.equal(planned, 0);
});

test('回归：重新规划可以指定依据的变量；只有 [era_both] 没有 [era_plan] 时不规划', async () => {
  const env = await setup();
  const { runPlan } = env.load('extra/plan');
  const { calls, deps } = scripted(['<VariableThink>无需规划</VariableThink>']);
  await runPlan('攻击', [], CONFIG, deps, { aborted: false }, { 敌人: { 生命: 99 } });
  assert.match(calls[0].map(p => p.content).join('\n'), /"生命":99/);

  const both = await setup({ entries: [entry('[era_both]设定', '共享设定')] });
  const second = scripted(['x']);
  assert.equal(
    (await both.load('extra/plan').runPlan('攻击', [], CONFIG, second.deps, { aborted: false })).status,
    'no_entries',
  );
  assert.equal(second.calls.length, 0);
});

test('主生成的条目过滤器：按最新变量在内存里排除、强制纳入（含文件里关闭的）、替换内容', async () => {
  const env = await setup();
  const { addEntryFilter } = env.load('extra/entry_filter');
  const seen = [];
  const contexts = new Set();
  addEntryFilter('测试.按生命', (entry, ctx) => {
    contexts.add(ctx);
    seen.push(ctx.purpose);
    if (entry.name === '低血量') return ctx.stat.敌人.生命 < 5;
    if (entry.name === '战斗') return `敌人剩余 ${ctx.stat.敌人.生命} 点生命`;
    return undefined;
  });
  const lores = {
    globalLore: [],
    characterLore: [
      { uid: 1, comment: '低血量', content: 'x', disable: false, constant: false },
      { uid: 2, comment: '战斗', content: '旧内容', disable: true, constant: false },
      { uid: 3, comment: '其他', content: '照常', disable: false, constant: false },
    ],
    chatLore: [],
    personaLore: [],
  };
  const { applyMainEntryFilters } = env.load('extra/controller');
  await applyMainEntryFilters(lores);
  assert.deepEqual(plain(lores.characterLore), [
    { uid: 2, comment: '战斗', content: '敌人剩余 10 点生命', disable: false, constant: true, useProbability: false },
    { uid: 3, comment: '其他', content: '照常', disable: false, constant: false },
  ]);
  assert.ok(seen.every(p => p === 'main'));
  assert.equal(contexts.size, 1, '同一次加载里每个条目收到同一个 ctx，过滤器可以按它缓存');
});

const lore_of = items => ({ globalLore: [], characterLore: items, chatLore: [], personaLore: [] });

test('回归：主生成的条目过滤器只在主生成期间运行；[era_plan] 条目总是移除', async () => {
  // 酒馆页面：deactivateSendButtons 置上 body.dataset.generating
  const env = await setup({ globals: { window: { document: { body: { dataset: { generating: 'true' } } } } } });
  const { addEntryFilter } = env.load('extra/entry_filter');
  let calls = 0;
  addEntryFilter('测试.排除', () => {
    calls++;
    return false;
  });
  const controller = env.load('extra/controller');
  const load = async () => {
    const lores = lore_of([
      { uid: 1, comment: '[era_plan]检定', content: '规划', world: '主书' },
      { uid: 2, comment: '普通', content: '剧情', world: '主书' },
    ]);
    await controller.filterLores(lores);
    return lores.characterLore.map(item => item.uid);
  };
  // 不在主生成中：切换聊天的预加载、其他脚本或 ERA 自己的 generateRaw
  assert.deepEqual(plain(await load()), [2]);
  // quiet 生成、dry run 不算主生成
  controller.noteGenerationStarted('quiet', false);
  assert.deepEqual(plain(await load()), [2]);
  controller.noteGenerationStarted('normal', true);
  assert.deepEqual(plain(await load()), [2]);
  assert.equal(calls, 0);
  for (const type of ['normal', 'swipe', 'regenerate', 'continue']) {
    controller.noteGenerationStarted(type, false);
    assert.deepEqual(plain(await load()), [], type);
    // 酒馆助手停止某个 generateRaw（带生成 ID）不是主生成结束
    controller.noteGenerationEnded('era_extra_1');
    assert.deepEqual(plain(await load()), [], type);
    controller.noteGenerationEnded();
    assert.deepEqual(plain(await load()), [2], type);
  }
  assert.equal(calls, 8);
});

/** 酒馆助手 generate() 相关测试用的环境：一个替换、一个排除的过滤器。should_silence 的 generate() 不置 body.dataset.generating。 */
async function script_env(options) {
  const env = await setup(options);
  const { addEntryFilter } = env.load('extra/entry_filter');
  const seen = [];
  addEntryFilter('测试.替换', (entry, ctx) => {
    seen.push(ctx.purpose);
    return entry.name === '动态' ? `生命 ${ctx.stat.敌人.生命}` : entry.name === '排除' ? false : undefined;
  });
  const controller = env.load('extra/controller');
  const load = async () => {
    const lores = lore_of([
      { uid: 1, comment: '动态', content: '旧', disable: true, constant: false, world: '主书' },
      { uid: 2, comment: '排除', content: 'x', disable: false, world: '主书' },
      { uid: 3, comment: '[era_plan]检定', content: '规划', world: '主书' },
    ]);
    await controller.filterLores(lores);
    return plain(lores.characterLore.map(item => `${item.uid}:${item.content}`));
  };
  // 照酒馆助手 4.12 的参数位置发出事件（src/function/generate/index.ts 与 responseGenerator.ts）
  const handlers = {};
  controller.trackScriptGenerations((event, listener) => (handlers[event] ??= []).push(listener));
  const emit = (event, ...args) => (handlers[event] ?? []).forEach(listener => listener(...args));
  const ev = {
    requested: (id, kind) => emit('js_generation_requested', id, kind, {}),
    started: id => emit('js_generation_started', id),
    ended: id => emit('js_generation_ended', '回复文本', id, undefined),
    stopped: id => emit('GENERATION_STOPPED', id),
  };
  return { env, controller, load, ev, seen };
}

const FILTERED = ['1:生命 10'];
const UNTOUCHED = ['1:旧', '2:x'];

test('酒馆助手 generate() 发起的生成也运行条目过滤器，generateRaw() 的不运行；按请求先后与世界书加载配对', async () => {
  const { load, ev, seen } = await script_env();
  // 没有请求时（预加载等）不运行
  assert.deepEqual(await load(), UNTOUCHED);
  // generate()：它的那次加载运行，用完即止
  ev.requested('g1', 'generate');
  assert.deepEqual(await load(), FILTERED);
  assert.deepEqual(await load(), UNTOUCHED, '配对用掉之后的加载不算');
  // generateRaw()（旁路请求、ERA 自己的分步更新和规划）不运行
  ev.requested('r1', 'generateRaw');
  assert.deepEqual(await load(), UNTOUCHED);
  // 两种同时发起：按先后配对
  ev.requested('r2', 'generateRaw');
  ev.requested('g2', 'generate');
  assert.deepEqual(await load(), UNTOUCHED, '先发起的 generateRaw');
  assert.deepEqual(await load(), FILTERED, '后发起的 generate');
  // 开始生成、结束之后不再配对（正常情况下这时世界书早已加载过）
  ev.requested('g3', 'generate');
  ev.started('g3');
  assert.deepEqual(await load(), UNTOUCHED);
  ev.requested('g4', 'generate');
  ev.ended('g4');
  assert.deepEqual(await load(), UNTOUCHED);
  // 同一个 ID 只记一次
  ev.requested('g5', 'generate');
  ev.requested('g5', 'generate');
  assert.deepEqual(await load(), FILTERED);
  assert.deepEqual(await load(), UNTOUCHED);
  assert.ok(seen.length > 0 && seen.every(p => p === 'main'));
});

test('generate() 配对：被停止的请求留着位置、不再运行过滤器；出错的请求不留后患；超时丢弃', async () => {
  const { env, controller, load, ev } = await script_env();
  // 停止（酒馆助手的停止带 ID）后它照样加载一次世界书：用掉自己的位置，后面的请求不错位
  ev.requested('g1', 'generate');
  ev.requested('g2', 'generate');
  ev.stopped('g1');
  assert.deepEqual(await load(), UNTOUCHED, '被停止的 g1');
  assert.deepEqual(await load(), FILTERED, 'g2');
  // 不带 ID 的停止（酒馆自己的）不影响酒馆助手的请求
  ev.requested('g3', 'generate');
  ev.stopped(undefined);
  assert.deepEqual(await load(), FILTERED);
  // 同一个 ID 正在生成时再次请求：酒馆助手直接报错、不加载世界书；那个 ID 的生成结束时一并去掉
  ev.requested('g4', 'generate');
  assert.deepEqual(await load(), FILTERED);
  ev.started('g4');
  ev.requested('g4', 'generate');
  ev.ended('g4');
  ev.requested('r1', 'generateRaw');
  assert.deepEqual(await load(), UNTOUCHED, '这次加载是 r1 的');
  // 生成开始后出错（429、超时）时酒馆助手不发结束事件：用同一个固定 ID 的下一回合照常运行过滤器
  ev.requested('fixed', 'generate');
  assert.deepEqual(await load(), FILTERED);
  ev.started('fixed');
  ev.requested('fixed', 'generate');
  assert.deepEqual(await load(), FILTERED, '下一回合');
  // 出错时酒馆助手不发事件：超过时限的请求不再配对（源码运行在测试宿主的上下文里，改那里的 Date）
  const ctxDate = require('node:vm').runInContext('Date', env.host.context);
  const realNow = ctxDate.now;
  ev.requested('g5', 'generate');
  ctxDate.now = () => realNow.call(ctxDate) + controller.SCRIPT_GENERATION_PAIR_MS + 1;
  try {
    assert.deepEqual(await load(), UNTOUCHED);
  } finally {
    ctxDate.now = realNow;
  }
});

test('generate() 配对：酒馆自己的生成（剧情、quiet、统计 token 的 dry run）的世界书加载不拿走酒馆助手的请求', async () => {
  // 酒馆页面：非 dry run 的生成进入生成状态（deactivateSendButtons）后才加载世界书
  const dataset = {};
  let textarea = '';
  const { env, controller, load, ev } = await script_env({
    globals: { window: { document: { body: { dataset } } }, $: () => ({ val: () => textarea }) },
  });
  // 酒馆助手加载世界书时，临时提示词 TEMP_USER_MESSAGE 是玩家输入；加载完清空
  const st = env.host.context.SillyTavern;
  const scriptLoad = async () => {
    st.extensionPrompts = { TEMP_USER_MESSAGE: { value: '玩家输入' } };
    try {
      return await load();
    } finally {
      st.extensionPrompts = { TEMP_USER_MESSAGE: { value: '' } };
    }
  };
  const tavern = (type, dryRun) => {
    controller.noteGenerationStarted(type, dryRun);
    if (!dryRun) dataset.generating = 'true';
  };
  const tavernDone = () => {
    delete dataset.generating;
    controller.noteGenerationEnded();
  };
  for (const [type, dryRun] of [
    ['normal', true],
    ['quiet', false],
  ]) {
    // 酒馆的加载先到
    ev.requested('g-' + type, 'generate');
    tavern(type, dryRun);
    assert.deepEqual(await load(), UNTOUCHED, `${type} 的加载`);
    assert.deepEqual(await scriptLoad(), FILTERED, 'generate() 自己的加载');
    tavernDone();
    // 酒馆助手的加载先到：这时还分不清，按酒馆助手的请求决定，请求留到下一次；
    // 于是紧接着的那次酒馆加载也被过滤（dry run 只统计 token；与剧情回合重叠的 quiet 生成少见）
    ev.requested('h-' + type, 'generate');
    tavern(type, dryRun);
    assert.deepEqual(await scriptLoad(), FILTERED, 'generate() 自己的加载');
    assert.deepEqual(await load(), FILTERED, `${type} 的加载`);
    tavernDone();
    assert.deepEqual(await load(), UNTOUCHED, '之后的加载');
  }
  // 酒馆的加载落在酒馆助手设上临时提示词、还没加载世界书的那段时间里：分不清是哪一次，
  // 按酒馆助手的请求决定（这次 dry run 也被过滤，只影响统计 token），请求留给酒馆助手自己的加载
  for (const [id, kind, expected] of [
    ['i-story', 'generate', FILTERED],
    ['i-raw', 'generateRaw', UNTOUCHED],
  ]) {
    ev.requested(id, kind);
    controller.noteGenerationStarted('normal', true);
    assert.deepEqual(await scriptLoad(), expected, `${kind}：dry run 的加载`);
    assert.deepEqual(await scriptLoad(), expected, `${kind}：自己的加载`);
    assert.deepEqual(await load(), UNTOUCHED, `${kind}：之后的加载`);
  }
  // 玩家输入为空的 generate()：临时提示词是空的，没有酒馆的生成时按先后配对
  ev.requested('g-empty', 'generate');
  assert.deepEqual(await load(), FILTERED);
  // 输入框里是斜杠命令时的 dry run（统计 token）也加载世界书，照样归酒馆
  textarea = '/echo 1';
  ev.requested('g-dry-cmd', 'generate');
  controller.noteGenerationStarted('normal', true);
  assert.deepEqual(await load(), UNTOUCHED, 'dry run 的加载');
  assert.deepEqual(await load(), FILTERED, 'generate() 自己的加载');
  textarea = '';
  // 非 dry run 的生成提前返回（群聊外层、没有连接后端），没有进入生成状态：它的记录作废
  ev.requested('g-early', 'generate');
  controller.noteGenerationStarted('normal', false);
  assert.deepEqual(await load(), FILTERED);
  // 酒馆的剧情生成进行中多加载一次世界书（向量扩展）：多出来的加载也归酒馆，不拿走酒馆助手的请求。
  // 玩家输入为空的 generate() 认不出临时提示词，它的加载在主生成结束之后才到
  ev.requested('g-vec', 'generate');
  tavern('normal', false);
  assert.deepEqual(await load(), FILTERED, '主生成的加载（主生成照常运行过滤器）');
  assert.deepEqual(await load(), FILTERED, '主生成多出来的加载');
  tavernDone();
  assert.deepEqual(await load(), FILTERED, 'generate() 自己的加载');
  assert.deepEqual(await load(), UNTOUCHED, 'g-vec 已经用掉');
});

test('酒馆自己的剧情生成进行时，世界书加载属于它；酒馆助手的请求留给自己的加载', async () => {
  const dataset = {};
  const { controller, load, ev } = await script_env({ globals: { window: { document: { body: { dataset } } } } });
  ev.requested('r1', 'generateRaw');
  controller.noteGenerationStarted('normal', false);
  dataset.generating = 'true';
  assert.deepEqual(await load(), FILTERED, '酒馆的主生成');
  delete dataset.generating;
  controller.noteGenerationEnded();
  assert.deepEqual(await load(), UNTOUCHED, 'r1 自己的加载');
});

test('generate() 发起的主生成：过滤器的匹配文本包括还没入楼的本回合玩家输入；原生生成、空输入时与以前一致', async () => {
  const dataset = {};
  const env = await setup({ globals: { window: { document: { body: { dataset } } } } });
  const { addEntryFilter } = env.load('extra/entry_filter');
  const texts = [];
  addEntryFilter('测试.看文本', (entry, ctx) => {
    texts.push(ctx.text);
    return entry.name === '望月澄' ? ctx.text.includes('望月澄') : undefined;
  });
  const controller = env.load('extra/controller');
  const handlers = {};
  controller.trackScriptGenerations((event, listener) => (handlers[event] ??= []).push(listener));
  const requested = (id, kind) => handlers.js_generation_requested.forEach(fn => fn(id, kind, {}));
  const st = env.host.context.SillyTavern;
  const load = async temp => {
    texts.length = 0;
    const lores = lore_of([{ uid: 1, comment: '望月澄', content: '人物设定', disable: true, world: '主书' }]);
    st.extensionPrompts = { TEMP_USER_MESSAGE: { value: temp } };
    const done = controller.filterLores(lores);
    // 酒馆助手在世界书加载完之后清掉临时提示词；过滤器等待同步时它可能已经变了
    st.extensionPrompts = { TEMP_USER_MESSAGE: { value: '' } };
    await done;
    return { sent: lores.characterLore.length === 1, text: texts[0] };
  };
  const base = '开场';

  // 没有在生成时不运行；先拿到原生生成时的文本作对照
  controller.noteGenerationStarted('normal', false);
  dataset.generating = 'true';
  const native = await load('');
  delete dataset.generating;
  controller.noteGenerationEnded();
  assert.equal(native.sent, false);
  assert.ok(native.text.startsWith(base) && !native.text.endsWith('\n'), '原生生成：与以前一致，不多出空行');

  // generate()：输入接在末尾，只出现在输入里的关键字能匹配到
  requested('g1', 'generate');
  const script = await load('顺便见见望月澄');
  assert.equal(script.sent, true);
  assert.equal(script.text, `${native.text}\n顺便见见望月澄`);

  // 输入为空（或只有空白）：与原生生成时完全一致
  for (const empty of ['', '  \n']) {
    requested('g-empty', 'generate');
    const result = await load(empty);
    assert.equal(result.text, native.text);
    assert.equal(result.sent, false);
  }

  // 标明为剧情回合的 generateRaw()：与 generate() 一样接上 user_input
  controller.markStoryGeneration('s1');
  requested('s1', 'generateRaw');
  assert.equal((await load('顺便见见望月澄')).text, `${native.text}\n顺便见见望月澄`);

  // 酒馆自己的主生成进行中，临时提示词里恰好有别人的内容：这次加载归酒馆，不接
  requested('g2', 'generateRaw');
  controller.noteGenerationStarted('normal', false);
  dataset.generating = 'true';
  st.extensionPrompts = { TEMP_USER_MESSAGE: { value: '' } };
  const tavern = await load('');
  assert.equal(tavern.text, native.text);
  delete dataset.generating;
  controller.noteGenerationEnded();

  // generateRaw()：照旧不运行过滤器
  requested('r1', 'generateRaw');
  const rawLoad = await load('旁路请求提到望月澄');
  assert.equal(rawLoad.text, undefined, '过滤器没有被调用');
});

test('generate() 发起的主生成：等待变量同步期间临时提示词被清掉，仍然用进入时读到的输入', async () => {
  const env = await setup();
  const { addEntryFilter } = env.load('extra/entry_filter');
  let seen = '';
  addEntryFilter('测试.看文本', (_entry, ctx) => void (seen = ctx.text));
  const controller = env.load('extra/controller');
  const queue = env.load('events/queue');
  const handlers = {};
  controller.trackScriptGenerations((event, listener) => (handlers[event] ??= []).push(listener));
  handlers.js_generation_requested.forEach(fn => fn('g1', 'generate', {}));
  const st = env.host.context.SillyTavern;
  st.extensionPrompts = { TEMP_USER_MESSAGE: { value: '去找望月澄' } };
  // 队列里有事件在处理：过滤器要先等它
  queue.pushToQueue('manual_sync', undefined);
  assert.equal(queue.isQueueIdle(), false);
  const done = controller.filterLores(lore_of([{ uid: 1, comment: '普通', content: 'x', world: '主书' }]));
  st.extensionPrompts = { TEMP_USER_MESSAGE: { value: '' } };
  await done;
  assert.ok(seen.endsWith('\n去找望月澄'), seen);
});

const WITH_REQUESTED = { iframe_events: { GENERATION_REQUESTED: 'js_generation_requested' } };

test('Era.features：酒馆助手有 js_generation_requested（4.10.0 起）时才报告 generateFilters、rawStoryFilters', async () => {
  const without = (await setup()).load('api/global').Era;
  const withEvent = (await setup({ globals: WITH_REQUESTED })).load('api/global').Era;
  for (const feature of ['generateFilters', 'rawStoryFilters']) {
    assert.equal(without.features.includes(feature), false, feature);
    assert.equal(withEvent.features.includes(feature), true, feature);
  }
  // 认不出请求的酒馆助手上标明不成，卡据此用自己的做法
  assert.equal(without.markStoryGeneration('s1'), false);
  assert.equal(withEvent.markStoryGeneration('s1'), true);
  for (const bad of ['', undefined, null, 1]) assert.equal(withEvent.markStoryGeneration(bad), false, String(bad));
});

test('Era.markStoryGeneration：标明的 generateRaw() 像 generate() 一样运行条目过滤器，只管接下来的一次', async () => {
  const { env, load, ev, seen } = await script_env({ globals: WITH_REQUESTED });
  const { Era } = env.load('api/global');
  Era.markStoryGeneration('s1');
  assert.deepEqual(await load(), UNTOUCHED, '还没有请求时的加载（预加载等）');
  ev.requested('s1', 'generateRaw');
  assert.deepEqual(await load(), FILTERED);
  assert.deepEqual(await load(), UNTOUCHED, '配对用掉之后的加载不算');
  assert.ok(seen.length > 0 && seen.every(p => p === 'main'));
  // 用过一次就没了：同一个 ID 的下一次请求（例如卡用固定 ID 发旁路请求）不运行，重试要再标明
  ev.started('s1');
  ev.requested('s1', 'generateRaw');
  assert.deepEqual(await load(), UNTOUCHED, '没有再标明');
  Era.markStoryGeneration('s1');
  // 上一次同 ID 生成的结束事件到得比标明还晚：不清掉新的标记
  ev.ended('s1');
  ev.requested('s1', 'generateRaw');
  assert.deepEqual(await load(), FILTERED, '重试前再标明');
  // 只认这个 ID：同时发起的旁路请求（含 ERA 自己的分步更新）不受影响，按先后配对
  Era.markStoryGeneration('s2');
  ev.requested('era_extra_1', 'generateRaw');
  ev.requested('s2', 'generateRaw');
  ev.requested('phone', 'generateRaw');
  assert.deepEqual(await load(), UNTOUCHED, '分步更新');
  assert.deepEqual(await load(), FILTERED, 's2');
  assert.deepEqual(await load(), UNTOUCHED, '手机消息');
  // 标明之后改用 generate()：只过滤一次，标记也用掉了
  Era.markStoryGeneration('s3');
  ev.requested('s3', 'generate');
  assert.deepEqual(await load(), FILTERED);
  ev.requested('s3', 'generateRaw');
  assert.deepEqual(await load(), UNTOUCHED);
});

test('Era.markStoryGeneration：停止、超时后标记作废，不带到下一次生成', async () => {
  const { env, controller, load, ev } = await script_env({ globals: WITH_REQUESTED });
  const { Era } = env.load('api/global');
  // 标明后、请求前停止
  Era.markStoryGeneration('s1');
  ev.stopped('s1');
  ev.requested('s1', 'generateRaw');
  assert.deepEqual(await load(), UNTOUCHED, '停止之后');
  // 请求后、加载前停止：照样加载一次世界书，用掉自己的位置，但不运行
  Era.markStoryGeneration('s2');
  ev.requested('s2', 'generateRaw');
  ev.stopped('s2');
  ev.requested('g1', 'generate');
  assert.deepEqual(await load(), UNTOUCHED, '被停止的 s2');
  assert.deepEqual(await load(), FILTERED, '后面的请求不错位');
  // 停止别的生成（例如 ERA 自己的请求超时）、酒馆自己的停止都不影响
  Era.markStoryGeneration('s3');
  ev.stopped('era_extra_1');
  ev.stopped(undefined);
  ev.requested('s3', 'generateRaw');
  assert.deepEqual(await load(), FILTERED);
  // 标明之后一直没有发起
  const ctxDate = require('node:vm').runInContext('Date', env.host.context);
  const realNow = ctxDate.now;
  Era.markStoryGeneration('s4');
  ctxDate.now = () => realNow.call(ctxDate) + controller.SCRIPT_GENERATION_PAIR_MS + 1;
  try {
    ev.requested('s4', 'generateRaw');
    assert.deepEqual(await load(), UNTOUCHED, '超时');
  } finally {
    ctxDate.now = realNow;
  }
});

test('回归：主生成强制纳入时关闭概率；带粘性或冷却的条目不改写，只能排除', async () => {
  const env = await setup();
  const { addEntryFilter } = env.load('extra/entry_filter');
  addEntryFilter('测试.粘性', entry => (entry.name.startsWith('排除') ? false : `新内容${entry.uid}`));
  const lores = lore_of([
    { uid: 1, comment: '普通', content: '旧', disable: true, constant: false, useProbability: true, probability: 10 },
    { uid: 2, comment: '粘性', content: '旧', disable: true, constant: false, sticky: 3 },
    { uid: 3, comment: '冷却', content: '旧', disable: false, constant: false, cooldown: 2 },
    { uid: 4, comment: '排除粘性', content: '旧', sticky: 3 },
    { uid: 5, comment: '无计时', content: '旧', disable: false, constant: false, sticky: 0, cooldown: null },
  ]);
  await env.load('extra/controller').applyMainEntryFilters(lores);
  assert.deepEqual(plain(lores.characterLore), [
    {
      uid: 1,
      comment: '普通',
      content: '新内容1',
      disable: false,
      constant: true,
      useProbability: false,
      probability: 10,
    },
    { uid: 2, comment: '粘性', content: '旧', disable: true, constant: false, sticky: 3 },
    { uid: 3, comment: '冷却', content: '旧', disable: false, constant: false, cooldown: 2 },
    {
      uid: 5,
      comment: '无计时',
      content: '新内容5',
      disable: false,
      constant: true,
      sticky: 0,
      cooldown: null,
      useProbability: false,
    },
  ]);
});

test('回归：普通发送时输入框有文字但没有规划块，不注入上一条玩家楼的旧摘要；输入框为空时才回退', async () => {
  const state = { text: '' };
  const injected = [];
  const env = create_env({
    globals: {
      $: selector => (typeof selector === 'function' ? undefined : { val: () => state.text }),
      injectPrompts: prompts => injected.push(...prompts.map(p => p.content)),
      uninjectPrompts: () => {},
    },
  });
  const { appendPlanBlock } = env.load('extra/plan');
  env.send('assistant', '开场');
  // 上一次发送后生成失败：最新一条是带规划块的玩家楼
  env.send('user', appendPlanBlock('攻击', '旧摘要', ''));
  const { injectPlanSummary } = env.load('extra/controller');
  const run = (type, text) => {
    state.text = text;
    injected.length = 0;
    injectPlanSummary(type, false);
    return injected.join('\n');
  };
  assert.equal(run('normal', '换个行动'), '');
  assert.match(run('normal', appendPlanBlock('换个行动', '新摘要', '')), /新摘要/);
  assert.match(run('normal', ''), /旧摘要/);
  assert.match(run('normal', '  '), /旧摘要/);
  // 滑动等不看输入框
  env.send('assistant', '回复');
  assert.match(run('swipe', '输入框里的草稿'), /旧摘要/);
});

test('规划提示词：开启“附带角色信息”时附上角色描述与用户人设，默认不加', async () => {
  const macros = { '{{description}}': '一位剑士', '{{persona}}': '旅行者' };
  const env = await setup({ globals: { substitudeMacros: text => macros[text] ?? text } });
  const { runPlan } = env.load('extra/plan');
  const off = scripted(['<VariableThink>无需规划</VariableThink>']);
  await runPlan('攻击', [], CONFIG, off.deps, { aborted: false });
  assert.doesNotMatch(off.calls[0].map(p => p.content).join('\n'), /角色描述|用户人设/);
  const on = scripted(['<VariableThink>无需规划</VariableThink>']);
  await runPlan('攻击', [], { ...CONFIG, 附带角色信息: '开启' }, on.deps, { aborted: false });
  const info = on.calls[0].find(p => p.content.includes('<角色描述>'));
  assert.equal(info.content, '<角色描述>\n一位剑士\n</角色描述>\n<用户人设>\n旅行者\n</用户人设>');
  assert.ok(on.calls[0].indexOf(info) > 1, '在规划规则之后');
});

test('规划请求：带上头部提示词、规划模型的预设与流式；记入 status().history（类型 plan）；没有 [era_plan] 条目时不记录', async () => {
  const requests = [];
  const env = await setup({
    globals: {
      generateRaw: async request => {
        requests.push(request);
        return `<PlanSummary>命中</PlanSummary>${T('Edit', { 敌人: { 生命: 6 } })}`;
      },
      stopGenerationById: () => true,
      getPresetNames: () => [],
      getPreset: name => {
        if (name !== 'in_use') throw new Error('预设不存在');
        return {
          settings: { temperature: 0.5 },
          prompts: [{ id: 'main', enabled: true, content: '当前预设的主提示' }],
        };
      },
    },
  });
  env.others.global = {
    ERA额外模型: {
      ...CONFIG,
      重试次数: 0,
      头部提示词: '破限',
      请求方式: '流式',
      规划模型预设: '使用当前预设',
      更新模型预设: '使用指定预设',
      更新模型预设名: '不存在',
    },
  };
  env.load('extra/config').loadExtraConfig();
  const controller = env.load('extra/controller');
  const result = await controller.planText('我挥剑砍向敌人');
  assert.equal(result.status, 'done');
  assert.deepEqual(plain(result.warnings), [], '规划不受更新模型预设的影响');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].should_stream, true);
  assert.deepEqual(plain(requests[0].ordered_prompts.slice(0, 2).map(p => p.content)), ['破限', '当前预设的主提示']);
  assert.match(requests[0].ordered_prompts[2].content, /你负责在写剧情之前/);
  assert.deepEqual(plain(requests[0].custom_api), { temperature: 0.5 });

  const { history, last } = controller.getExtraStatus();
  assert.equal(last, null, 'last 只记分步更新');
  assert.equal(history.length, 1);
  assert.equal(history[0].type, 'plan');
  assert.equal(history[0].mk, '');
  assert.equal(history[0].status, 'done');
  assert.equal(history[0].ok, true);
  assert.equal(history[0].prompt[0].group, '规划');
  assert.equal(history[0].prompt[0].messages[0].content, '破限');
  assert.match(history[0].rawReply, /PlanSummary/);

  // 读不到预设时记入告警
  env.others.global.ERA额外模型.规划模型预设 = '使用指定预设';
  env.others.global.ERA额外模型.规划模型预设名 = '已删除';
  env.load('extra/config').loadExtraConfig();
  const missing = await controller.planText('再砍一剑');
  assert.match(missing.warnings.join('\n'), /无法读取预设“已删除”/);
  assert.equal(controller.getExtraStatus().history.length, 2);
  assert.match(controller.getExtraStatus().history[0].warnings.join('\n'), /已删除/);

  // 重新规划时传入的是玩家楼的原文：消息密钥和原来的规划块都不发给规划模型
  await controller.planText(
    '再砍一剑<era_data>{"era-message-key"="era_mk_1_x"}</era_data>\n<era_plan>\n<PlanSummary>旧</PlanSummary>\n</era_plan>',
  );
  const sent = requests[requests.length - 1].ordered_prompts.map(p => p.content).join('\n');
  assert.ok(sent.includes('<玩家这一轮的行动>\n再砍一剑\n</玩家这一轮的行动>'));
  assert.doesNotMatch(sent, /era_data|era-message-key|PlanSummary>旧/);

  const none = await setup({ entries: [entry('[era_update]规则', '更新规则')] });
  const noneController = none.load('extra/controller');
  assert.equal((await noneController.planText('攻击')).status, 'no_entries');
  assert.deepEqual(plain(noneController.getExtraStatus().history), []);
});

test('回归：摘要只在思考块之外取（思考里提到标签名、接口丢掉开头的 <think> 都不影响）', async () => {
  const env = await setup();
  const { runPlan } = env.load('extra/plan');
  const output =
    '先想一想：只需输出 `<PlanSummary>` 说明结果。\n</think>\n<PlanSummary>未命中，木桩不变。</PlanSummary>';
  const { deps } = scripted([output]);
  const result = await runPlan('攻击', [], CONFIG, deps, { aborted: false });
  assert.equal(result.status, 'done');
  assert.equal(result.summary, '未命中，木桩不变。');
  const second = scripted(['<think>草稿 <PlanSummary>错的</PlanSummary></think><PlanSummary>对的</PlanSummary>']);
  assert.equal((await runPlan('攻击', [], CONFIG, second.deps, { aborted: false })).summary, '对的');
});

// ============================ 功能组合（2.0.6 整理） ============================

test('规划 × 指令外层标签：试算与写入同形，写错的规划输出照样带着问题重试', async () => {
  const env = create_env({ settings: { 指令外层标签: 'ERA_Update' } });
  env.send('assistant', `开场<ERA_Update>${T('Insert', { 敌人: { 生命: 10 } })}</ERA_Update>`);
  await env.sync();
  const { runPlan, appendPlanBlock } = env.load('extra/plan');
  const bad = `<PlanSummary>命中</PlanSummary>${T('Edit', { 不存在: { a: 1 } })}`;
  const good = `<PlanSummary>命中</PlanSummary>${T('Edit', { 敌人: { 生命: '-=4' } })}`;
  const { calls, deps } = scripted([bad, good]);
  const result = await runPlan('攻击', [], CONFIG, deps, { aborted: false });
  assert.equal(calls.length, 2, '第一次的输出路径不存在，应当重试');
  assert.equal(result.status, 'done');
  env.send('user', appendPlanBlock('攻击', result.summary, result.blocks));
  await env.sync();
  assert.equal(env.stat().敌人.生命, 6);
});

test('规划的提示词：数字的增减要求用增量写法；“ERA 表达式规则”不发给规划模型', async () => {
  const { ERA_EXPR_RULE_ENTRY_NAME } = create_env().load('initer/manual/worldbook_entries/era_expr_rule');
  const env = await setup({
    entries: [
      entry('[era_plan]检定', '攻击时掷 d20'),
      entry(ERA_EXPR_RULE_ENTRY_NAME, '掷骰时写 {"$expr": "roll(1, 6)"}'),
    ],
  });
  const { runPlan } = env.load('extra/plan');
  const { calls, deps } = scripted([`<PlanSummary>命中</PlanSummary>${T('Edit', { 敌人: { 生命: '-=4' } })}`]);
  const result = await runPlan('攻击', [], CONFIG, deps, { aborted: false });
  assert.equal(result.status, 'done');
  const system = calls[0]
    .filter(p => p.role === 'system')
    .map(p => p.content)
    .join('\n');
  assert.match(system, /增量写法/);
  assert.match(system, /不要使用 \$expr/);
  assert.doesNotMatch(system, /roll\(1, 6\)/, '表达式规则与“不要使用 $expr”矛盾，不能发给规划模型');
  assert.match(system, /攻击时掷 d20/);
});

test('规划用增量写时，晚到的改动不会被盖掉', async () => {
  const env = create_env();
  const tickets = env.load('events/handlers/api/tickets');
  const handler = env.load('events/handlers/api/handler');
  const { appendPlanBlock } = env.load('extra/plan');
  env.send('assistant', `开场${T('Insert', { 法力: 10 })}`);
  env.send('user', appendPlanBlock('施放火球', '火球消耗 2 点法力', T('Edit', { 法力: '-=2' })));
  await env.sync();
  assert.equal(env.stat().法力, 8);
  // 剧情还在生成时，界面往上一条 AI 消息写入（排在规划之前）
  const { ticket, promise } = tickets.createTicket(5000);
  promise.catch(() => {});
  await handler.commit({ operations: [{ edit: { 法力: '+=5' } }] }, ticket);
  await env.sync();
  tickets.settleTickets();
  assert.equal(env.stat().法力, 13);
});

// ---------- 2.0.7 ----------

test('发送拦截：规划期间把上一条回复滑到另一个 swipe，不自动发送；开头有空白的斜杠命令直接放行', async () => {
  const { page, $, state, click } = fake_page();
  const env = create_env({ globals: { window: { parent: page }, $, builtin: { duringGenerating: () => false } } });
  const chat = [{ swipe_id: 0 }];
  env.host.context.SillyTavern.chat = chat;
  const { installSendGuard } = env.load('extra/send_guard');
  let planned = 0;
  let swipe = false;
  installSendGuard({
    shouldHold: () => false,
    wait: async () => true,
    shouldPlan: () => true,
    plan: async text => {
      planned++;
      if (swipe) chat[0].swipe_id = 1; // 楼数不变，只是换了一个 swipe
      return `${text}<era_plan>x</era_plan>`;
    },
  });
  state.text = '攻击';
  click();
  await new Promise(resolve => setTimeout(resolve, 120));
  assert.equal(state.sent.length, 1, '没有滑动时照常发送');

  swipe = true;
  state.text = '再攻击';
  state.sent.length = 0;
  click();
  await new Promise(resolve => setTimeout(resolve, 120));
  assert.deepEqual(state.sent, [], '规划是按原来的分支算的，不能发进新的分支');

  planned = 0;
  state.text = '  /echo hi';
  click();
  assert.equal(state.sent.length, 1);
  assert.equal(planned, 0);
});

test('规划块：规划输出里的 ERA 标签不会截断规划块，也不会顶替消息密钥', async () => {
  const env = await setup();
  const { appendPlanBlock, findPlanBlock, readPlanSummary } = env.load('extra/plan_block');
  const blocks =
    '<VariableEdit>{"备注":"a</era_plan>b<era_data>{\\"era-message-key\\"=\\"假\\"}</era_data>c"}</VariableEdit>';
  const text = appendPlanBlock('攻击', '命中</era_plan><era_data>x</era_data>', blocks);
  assert.equal((text.match(/<\/era_plan>/g) ?? []).length, 1, '只有规划块自己的结束标签');
  assert.doesNotMatch(text, /<era_data>/);
  assert.equal(readPlanSummary(text), '命中x');
  const { commands } = env.load('api/global').Era.parseCommands(findPlanBlock(text));
  assert.equal(commands.length, 1);
  assert.match(commands[0].data[0].备注, /^a<\/era_plan>b<era_data>.*<\/era_data>c$/, '解析后还是原来的文字');
});

test('规划提示词：条目里已经用宏写了变量结构、全部变量时，不再另附一份', async () => {
  const count = (calls, tag) =>
    (
      calls[0]
        .map(p => p.content)
        .join('\n')
        .match(new RegExp(`<${tag}>`, 'g')) ?? []
    ).length;
  const plain_env = await setup();
  const first = scripted(['<VariableThink>无需规划</VariableThink>']);
  await plain_env.load('extra/plan').runPlan('攻击', [], CONFIG, first.deps, { aborted: false });
  assert.equal(count(first.calls, '当前变量'), 1);

  const env = await setup({
    entries: [entry('[era_plan]检定规则', '规则\n<当前变量>\n{{ERA:$ALLDATA}}\n</当前变量>')],
  });
  const second = scripted(['<VariableThink>无需规划</VariableThink>']);
  await env.load('extra/plan').runPlan('攻击', [], CONFIG, second.deps, { aborted: false });
  assert.equal(count(second.calls, '当前变量'), 1, '只有条目里自己写的那一份');
  assert.match(second.calls[0].map(p => p.content).join('\n'), /"生命":10/);
});

test('本次补充要求：重新规划带上时附在最后，重试也带着；不带时没有这一段', async () => {
  const env = await setup();
  const { runPlan } = env.load('extra/plan');
  const run = scripted(['<PlanSummary>命中</PlanSummary>', '<PlanSummary>命中</PlanSummary>']);
  await runPlan('攻击', [], CONFIG, run.deps, { aborted: false }, undefined, '  这次按困难难度算  ');
  const last = run.calls[0].at(-1).content;
  assert.match(last, /<本次补充要求>\n这次按困难难度算\n<\/本次补充要求>/);
  assert.ok(last.indexOf('<本次补充要求>') > last.indexOf('<可用的骰子>'), '放在骰子和附加要求之后');

  const plain_run = scripted(['<VariableThink>无需规划</VariableThink>']);
  await runPlan('攻击', [], CONFIG, plain_run.deps, { aborted: false });
  assert.doesNotMatch(plain_run.calls[0].map(p => p.content).join('\n'), /本次补充要求/);

  const blank = scripted(['<VariableThink>无需规划</VariableThink>']);
  await runPlan('攻击', [], CONFIG, blank.deps, { aborted: false }, undefined, '   ');
  assert.doesNotMatch(blank.calls[0].map(p => p.content).join('\n'), /本次补充要求/, '只有空白时不加');

  // 输出有问题要重写时，重写的请求同样带着补充要求
  const retry = scripted([
    '<PlanSummary>命中</PlanSummary><VariableEdit>{"不存在":{"x":1}}</VariableEdit>',
    '<PlanSummary>命中</PlanSummary>',
  ]);
  await runPlan('攻击', [], CONFIG, retry.deps, { aborted: false }, undefined, '按困难难度');
  assert.ok(retry.calls.length >= 2, '第一次输出有问题，发了第二次');
  for (const call of retry.calls) assert.match(call.map(p => p.content).join('\n'), /<本次补充要求>\n按困难难度/);
});
