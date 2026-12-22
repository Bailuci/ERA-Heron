/*
 * 修改声明（AFPL 第 2(c)(i) 条）：本文件由 Bailuci 新增。
 * 日期：2026-12-21
 * 目的：字段规则（角色卡变量“ERA字段规则”）：每回合限幅、只写一次、最多保留、用完删除、自动计算
 * 原项目：RockingSisyphus/ERA-EfficientRollbackArchitecture，修改记录见仓库根目录的 更新日志.md
 */
/**
 * @file ERA 变量框架 - 字段规则
 * @description
 * 作者在角色卡变量 `ERA字段规则` 里按字段路径写规则，不用写脚本：
 *
 * ```yaml
 * ERA字段规则:
 *   人物.*.好感: { 每回合: [-10, 5] }
 *   人物.*.初见: { 只写一次: true }
 *   流水: { 最多保留: 20 }
 *   背包.*: { 用完删除: 数量 }
 *   主角.生命上限: { 自动计算: 60 + 等级 * 10 }
 * ```
 *
 * 规则存在角色卡里而不是变量里：旧聊天从下一次计算起就能用，不会随每个人物重复保存，AI 也改不到。
 * 与钩子、schema 一样，重算旧楼时按当前的规则算；结果只由正文、旁路写入和规则决定，不用随机数。
 *
 * - `每回合`、`只写一次` 只约束 AI 写的指令（正文、分步更新），界面、工具、钩子和玩家消息里的指令不受限；
 * - `最多保留`、`用完删除`、`自动计算` 不分是谁写的。
 */
'use strict';

import { getCurrentOwner } from '../api/schema_registry';
import { escapeEraKey, unescapeEraData } from '../utils/data';
import { Logger } from '../utils/log';
import type { EraCommand } from '../utils/message';
import { evaluateExpr, ExprError, type ExprFnResolver, resolveBuiltinExprFn } from './crud/expr';

const logger = new Logger();

/** 角色卡变量中存放字段规则的键名。 */
export const FIELD_RULES_KEY = 'ERA字段规则';

/** `自动计算` 之间可以互相引用，最多重复计算这么多遍直到不再变化。 */
const FORMULA_PASSES = 5;

export interface FieldRule {
  /** 作者写的路径。 */
  pattern: string;
  /** 拆开并转义过的路径；`*` 表示这一层的任意键。 */
  segs: string[];
  /** 一回合里最多降多少、升多少（降是负数或 0）；`null` 表示不限。 */
  每回合?: [number | null, number | null];
  只写一次?: boolean;
  最多保留?: number;
  /** 表示数量的字段名；`true` 表示这一项本身就是数量。 */
  用完删除?: string | true;
  自动计算?: string;
}

const RULE_NAMES = ['每回合', '只写一次', '最多保留', '用完删除', '自动计算'];

/** 规则产生的日志条目上的标记，只用于显示。 */
export const RULE_MARK = '字段规则';

// ==================================================================
// 解析
// ==================================================================

const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** `5` 表示升降都不超过 5；`[-10, 5]` 分别是最多降、最多升，写 `null` 表示那一边不限。 */
function parseLimit(value: unknown): [number | null, number | null] | null {
  if (isFiniteNumber(value)) return [-Math.abs(value), Math.abs(value)];
  if (!Array.isArray(value) || value.length !== 2) return null;
  if (!value.every(item => item === null || isFiniteNumber(item))) return null;
  const [low, high] = value as [number | null, number | null];
  if ((low !== null && low > 0) || (high !== null && high < 0)) return null;
  return [low, high];
}

/** 解析角色卡变量里的规则。写错的规则跳过，并在 `problems` 里说明。 */
export function parseFieldRules(raw: unknown): { rules: FieldRule[]; problems: string[] } {
  const rules: FieldRule[] = [];
  const problems: string[] = [];
  if (raw === undefined || raw === null) return { rules, problems };
  if (!_.isPlainObject(raw)) return { rules, problems: ['应当是一个对象：字段路径 → 规则'] };

  for (const [pattern, body] of Object.entries(raw as Record<string, unknown>)) {
    const names = _.toPath(pattern);
    if (names.length === 0 || names.some(name => name.trim() === '')) {
      problems.push(`路径“${pattern}”无法识别`);
      continue;
    }
    if (names.some(name => name.startsWith('$'))) {
      problems.push(`“${pattern}”：不能给 $ 开头的字段写规则`);
      continue;
    }
    if (!_.isPlainObject(body)) {
      problems.push(`“${pattern}”：规则要写成对象，例如 { 每回合: 5 }`);
      continue;
    }
    const rule: FieldRule = {
      pattern,
      segs: names.map(name => (name === '*' ? '*' : escapeEraKey(name))),
    };
    for (const [name, value] of Object.entries(body as Record<string, unknown>)) {
      if (!RULE_NAMES.includes(name)) {
        problems.push(`“${pattern}”：不认识的规则“${name}”，可用的有 ${RULE_NAMES.join('、')}`);
      } else if (name === '每回合') {
        const limit = parseLimit(value);
        if (limit) rule.每回合 = limit;
        else problems.push(`“${pattern}”：每回合要写成一个数字，或 [最多降, 最多升]，例如 [-10, 5]`);
      } else if (name === '只写一次') {
        if (typeof value === 'boolean') rule.只写一次 = value;
        else problems.push(`“${pattern}”：只写一次要写成 true`);
      } else if (name === '最多保留') {
        if (isFiniteNumber(value) && Number.isInteger(value) && value >= 1) rule.最多保留 = value;
        else problems.push(`“${pattern}”：最多保留要写成不小于 1 的整数`);
      } else if (name === '用完删除') {
        if (value === true) rule.用完删除 = true;
        else if (typeof value === 'string' && value.trim() !== '') rule.用完删除 = escapeEraKey(value.trim());
        else problems.push(`“${pattern}”：用完删除要写成表示数量的字段名，例如 数量`);
      } else if (name === '自动计算') {
        if (rule.segs[rule.segs.length - 1] === '*') {
          problems.push(`“${pattern}”：自动计算的路径最后一段不能是 *`);
        } else if (isFiniteNumber(value) || (typeof value === 'string' && value.trim() !== '')) {
          rule.自动计算 = String(value);
        } else {
          problems.push(`“${pattern}”：自动计算要写成公式，例如 60 + 等级 * 10`);
        }
      }
    }
    if (RULE_NAMES.some(name => (rule as any)[name] !== undefined && (rule as any)[name] !== false)) rules.push(rule);
  }
  return { rules, problems };
}

// ==================================================================
// 当前角色卡的规则
// ==================================================================

let active: { owner: string; raw: unknown; rules: FieldRule[]; problems: string[] } | null = null;
let notified = '';

/** 重新读取当前角色卡的规则。每次同步、试算开始时调用一次，写法有误时提示一次。 */
export function refreshFieldRules(): void {
  const owner = getCurrentOwner();
  let raw: unknown;
  try {
    raw = _.get(getVariables({ type: 'character' }), [FIELD_RULES_KEY]);
  } catch {
    raw = undefined; // 没有打开角色卡（例如群聊）
  }
  if (active && active.owner === owner && _.isEqual(active.raw, raw)) return;
  active = { owner, raw: _.cloneDeep(raw), ...parseFieldRules(raw) };
  const signature = `${owner}|${active.problems.join('|')}`;
  if (active.problems.length > 0 && signature !== notified) {
    notified = signature;
    logger.warn('refreshFieldRules', `角色卡变量 ${FIELD_RULES_KEY} 写法有误`, active.problems);
    toastr.warning(
      active.problems
        .slice(0, 3)
        .map(line => _.escape(line))
        .join('<br>'),
      `[ERA] 角色卡变量“${FIELD_RULES_KEY}”写法有误，写错的部分没有生效`,
      { escapeHtml: false },
    );
  }
}

/** 当前生效的字段规则。切换角色卡后、下一次同步之前会自动重读，不会用到上一张卡的规则。 */
export function getFieldRules(): FieldRule[] {
  if (!active || active.owner !== getCurrentOwner()) refreshFieldRules();
  return active?.rules ?? [];
}

/** 当前角色卡的规则写法里的问题（面板“诊断”页用）。 */
export function getFieldRuleProblems(): string[] {
  getFieldRules();
  return active?.problems ?? [];
}

/** 给模型和作者看的说明，每条规则一行；没有规则时为空数组。 */
export function describeFieldRules(rules: FieldRule[] = getFieldRules()): string[] {
  const lines: string[] = [];
  for (const rule of rules) {
    const parts: string[] = [];
    if (rule.每回合) {
      const [low, high] = rule.每回合;
      const limits = _.compact([
        high === null ? '' : high === 0 ? '不能增加' : `最多增加 ${high}`,
        low === null ? '' : low === 0 ? '不能减少' : `最多减少 ${-low}`,
      ]);
      if (limits.length > 0) parts.push(`一回合${limits.join('、')}，超出的部分不算`);
    }
    if (rule.只写一次) parts.push('写下之后不能再改');
    if (rule.最多保留 !== undefined) parts.push(`只保留最近 ${rule.最多保留} 条，更早的自动移除`);
    if (rule.用完删除 !== undefined) {
      const name = rule.用完删除 === true ? '数量' : unescapeEraData(rule.用完删除);
      parts.push(`${name}减到 0 时自动移除，不用另外删除`);
    }
    if (rule.自动计算 !== undefined) parts.push(`自动计算（${rule.自动计算}），不要修改`);
    if (parts.length > 0) lines.push(`${rule.pattern}：${parts.join('；')}`);
  }
  return lines;
}

// ==================================================================
// 执行
// ==================================================================

/** 按路径（含 `*`）找出 `stat` 中实际存在的位置。`*` 只匹配对象的键，不匹配数组下标与 `$` 开头的键。 */
function expand(stat: any, segs: string[]): string[][] {
  let found: { path: string[]; node: any }[] = [{ path: [], node: stat }];
  for (const seg of segs) {
    const next: typeof found = [];
    for (const { path, node } of found) {
      if (!_.isPlainObject(node)) continue;
      const keys =
        seg === '*' ? Object.keys(node).filter(key => !key.startsWith('$')) : _.has(node, [seg]) ? [seg] : [];
      for (const key of keys) next.push({ path: [...path, key], node: node[key] });
    }
    found = next;
  }
  // 键名会被 lodash 拆成多段时，日志里无法表达这个位置
  return found.map(item => item.path).filter(path => _.isEqual(_.toPath(path.join('.')), path));
}

const isBlank = (value: any): boolean =>
  value === undefined ||
  value === null ||
  value === '' ||
  (Array.isArray(value) && value.length === 0) ||
  (_.isPlainObject(value) && Object.keys(value).every(key => key.startsWith('$')));

/** 受 `$meta.necessary` 保护、不能直接删除的节点。 */
const isNecessary = (node: any): boolean => ['self', 'all'].includes(_.get(node, ['$meta', 'necessary']));

/** 去掉浮点误差（0.1 + 0.2）。 */
const tidy = (value: number): number => Number(value.toPrecision(15));

/** AI 写的指令：正文与分步更新的输出。界面通过 `Era.applyText` 提交的文本不算。 */
export const isAiCommand = (command: Pick<EraCommand, 'origin' | 'source'>): boolean =>
  (command.origin ?? 'text') === 'text' && command.source !== 'api';

export interface RuleStep {
  stat: any;
  log: any[];
}

/** 按路径写入（`undefined` 表示删除），返回新的状态和日志；不修改传入的 `stat`。 */
function write(stat: any, changes: { path: string[]; value: any }[]): RuleStep {
  if (changes.length === 0) return { stat, log: [] };
  const next = _.cloneDeep(stat);
  const log: any[] = [];
  for (const { path, value } of changes) {
    const key = path.join('.');
    const exists = _.has(next, path);
    const old = exists ? _.cloneDeep(_.get(next, path)) : undefined;
    if (value === undefined) {
      if (!exists) continue;
      _.unset(next, path);
      log.push({ op: 'delete', path: key, value_old: old, by: RULE_MARK });
    } else {
      _.set(next, path, _.cloneDeep(value));
      log.push(
        exists
          ? { op: 'update', path: key, value_old: old, value_new: _.cloneDeep(value), by: RULE_MARK }
          : { op: 'insert', path: key, value_new: _.cloneDeep(value), by: RULE_MARK },
      );
    }
  }
  return { stat: next, log };
}

/**
 * 约束 AI 写入的规则（`每回合`、`只写一次`）。每楼新建一个，以本楼开始前的变量为准：
 * 本楼新建的人物、开场白的初始化没有“之前的值”，不受限。
 */
export class AiWriteGuard {
  private readonly limits: { path: string[]; low: number | null; high: number | null; delta: number; last: number }[] =
    [];
  private readonly once: { path: string[]; last: any }[] = [];

  constructor(rules: FieldRule[], initialStat: any) {
    for (const rule of rules) {
      if (!rule.每回合 && !rule.只写一次) continue;
      for (const path of expand(initialStat, rule.segs)) {
        const value = _.get(initialStat, path);
        if (rule.每回合 && isFiniteNumber(value)) {
          const [low, high] = rule.每回合;
          this.limits.push({ path, low, high, delta: 0, last: value });
        }
        if (rule.只写一次 && !isBlank(value)) this.once.push({ path, last: _.cloneDeep(value) });
      }
    }
  }

  get idle(): boolean {
    return this.limits.length === 0 && this.once.length === 0;
  }

  /** 每条指令执行后调用：记下 AI 造成的增减；AI 改了只能写一次的字段时，立即改回去。 */
  afterCommand(stat: any, byAi: boolean): RuleStep {
    for (const item of this.limits) {
      const value = _.get(stat, item.path);
      if (!isFiniteNumber(value)) continue; // 暂时被删掉或写成了别的类型：等它再变回数字时一并计入
      if (byAi) item.delta += value - item.last;
      item.last = value;
    }
    const changes: { path: string[]; value: any }[] = [];
    for (const item of this.once) {
      const value = _.get(stat, item.path);
      if (_.isEqual(value, item.last)) continue;
      if (!byAi) {
        item.last = _.cloneDeep(value);
        continue;
      }
      // 整个上级都被删掉了（例如删除了这个人物）：不是在改这个字段，不恢复
      const parent = item.path.length > 1 ? _.get(stat, item.path.slice(0, -1)) : stat;
      if (isBlank(item.last) || !_.isPlainObject(parent)) continue;
      changes.push({ path: item.path, value: item.last });
    }
    return write(stat, changes);
  }

  /** 全部指令执行完之后调用：把 AI 造成的总增减压到限幅之内。 */
  settle(stat: any): RuleStep {
    const changes: { path: string[]; value: any }[] = [];
    for (const { path, low, high, delta } of this.limits) {
      const allowed = Math.min(high ?? Infinity, Math.max(low ?? -Infinity, delta));
      const value = _.get(stat, path);
      if (allowed === delta || !isFiniteNumber(value)) continue;
      changes.push({ path, value: tidy(value - delta + allowed) });
    }
    return write(stat, changes);
  }
}

/** 自动计算的结果必须与次数无关：每一楼都会重算，不能掷骰。 */
const formulaResolver =
  (resolve: ExprFnResolver): ExprFnResolver =>
  name =>
    name === 'random' || name === 'roll'
      ? {
          minArgs: 0,
          maxArgs: 16,
          call() {
            throw new ExprError('自动计算里不能用随机数：它每一楼都会重新计算');
          },
        }
      : resolve(name);

function computeFormulas(
  rules: FieldRule[],
  stat: any,
  initialStat: any,
  resolveFn: ExprFnResolver,
  problems: string[],
): RuleStep {
  const formulas = rules.filter(rule => rule.自动计算 !== undefined);
  if (formulas.length === 0) return { stat, log: [] };
  const resolve = formulaResolver(resolveFn);
  let current = stat;
  const log: any[] = [];
  for (let pass = 0; pass < FORMULA_PASSES; pass++) {
    let changed = false;
    for (const rule of formulas) {
      const name = rule.segs[rule.segs.length - 1];
      const parents = rule.segs.length > 1 ? expand(current, rule.segs.slice(0, -1)) : [[]];
      for (const parentPath of parents) {
        const parent = parentPath.length > 0 ? _.get(current, parentPath) : current;
        if (!_.isPlainObject(parent)) continue;
        // 公式里的名字先在同一层找（同一个人物的“等级”），找不到再从最外层找
        const scope = (root: any) => ({ ...root, ...(parentPath.length > 0 ? _.get(root, parentPath) : {}) });
        const result = evaluateExpr(rule.自动计算!, {
          stat: scope(current),
          oldStat: scope(initialStat ?? {}),
          seed: '',
          resolveFn: resolve,
        });
        const path = [...parentPath, name];
        if (!result.ok) {
          const text = `${unescapeEraData(path.join('.'))}：${result.reason}`;
          if (!problems.includes(text)) problems.push(text);
          continue;
        }
        if (parent[name] === result.value) continue;
        const step = write(current, [{ path, value: result.value }]);
        current = step.stat;
        log.push(...step.log);
        changed = true;
      }
    }
    if (!changed) break;
  }
  return { stat: current, log };
}

/** 不分来源的规则：`用完删除`、`最多保留`、`自动计算`。`problems` 收集算不出来的公式。 */
export function applyUpkeepRules(
  rules: FieldRule[],
  stat: any,
  initialStat: any,
  problems: string[],
  resolveFn: ExprFnResolver = resolveBuiltinExprFn,
): RuleStep {
  let current = stat;
  const log: any[] = [];
  const commit = (changes: { path: string[]; value: any }[]) => {
    const step = write(current, changes);
    current = step.stat;
    log.push(...step.log);
  };

  for (const rule of rules) {
    const field = rule.用完删除;
    if (field === undefined) continue;
    const used = (item: any): boolean => {
      const amount = field === true ? item : _.isPlainObject(item) ? item[field] : undefined;
      return isFiniteNumber(amount) && amount <= 0 && !isNecessary(item);
    };
    // `背包.*`：背包是数组时，整个数组一起替换
    if (rule.segs[rule.segs.length - 1] === '*') {
      const parentSegs = rule.segs.slice(0, -1);
      const lists = parentSegs.length > 0 ? expand(current, parentSegs) : [];
      commit(
        lists.flatMap(path => {
          const list = _.get(current, path);
          return Array.isArray(list) && list.some(used) ? [{ path, value: list.filter(item => !used(item)) }] : [];
        }),
      );
    }
    commit(
      expand(current, rule.segs)
        .filter(path => used(_.get(current, path)))
        .map(path => ({ path, value: undefined })),
    );
  }

  for (const rule of rules) {
    const keep = rule.最多保留;
    if (keep === undefined) continue;
    commit(
      expand(current, rule.segs).flatMap((path): { path: string[]; value: any }[] => {
        const list = _.get(current, path);
        if (Array.isArray(list)) return list.length > keep ? [{ path, value: list.slice(-keep) }] : [];
        if (!_.isPlainObject(list)) return [];
        const keys = Object.keys(list).filter(key => !key.startsWith('$'));
        return keys
          .slice(0, Math.max(0, keys.length - keep))
          .filter(key => !isNecessary(list[key]) && _.isEqual(_.toPath(key), [key]))
          .map(key => ({ path: [...path, key], value: undefined }));
      }),
    );
  }

  const formulas = computeFormulas(rules, current, initialStat, resolveFn, problems);
  return { stat: formulas.stat, log: [...log, ...formulas.log] };
}
