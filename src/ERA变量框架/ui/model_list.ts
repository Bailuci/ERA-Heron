/*
 * 修改声明（AFPL 第 2(c)(i) 条）：本文件由 Bailuci 新增。
 * 日期：2026-12-03
 * 目的：面板“分步更新”的接口设置：三种来源都可以读取模型列表，不用手打模型名
 * 原项目：RockingSisyphus/ERA-EfficientRollbackArchitecture，修改记录见仓库根目录的 更新日志.md
 */
/**
 * @file ERA 变量框架 - 读取模型列表
 * @description
 * - 自定义接口：按填写的地址和密钥请求（酒馆助手的 `getModelList`）。
 * - 跟随酒馆：酒馆的“API 连接”面板连接成功后已经把模型列进了它的下拉框，直接读页面上的下拉框，不发请求。
 * - 代理预设：酒馆不向脚本公开代理预设的地址和密码。预设正是酒馆当前选中的那个时，用酒馆当前的反向代理设置请求；
 *   否则读不到，提示玩家先在酒馆里选中它。
 */
'use strict';

import type { ExtraApi } from '../extra/config';

/** 页面上一个下拉框的内容。 */
export interface ModelSelect {
  id: string;
  /** 当前选中的值。 */
  value: string;
  options: string[];
}

const clean = (models: readonly unknown[]): string[] =>
  _.sortedUniq(
    models
      .map(model => String(model ?? '').trim())
      .filter(Boolean)
      .sort(),
  );

/**
 * 从酒馆页面的各个模型下拉框里，挑出当前连接用的那一个的选项。
 * 酒馆给每种接口类型各放一个下拉框（`model_xxx_select`），当前用的那个选中的正是当前模型；
 * 有多个符合时取选项最多的。找不到时返回空数组。
 */
export function pickModelOptions(selects: readonly ModelSelect[], currentModel: string): string[] {
  const model = String(currentModel ?? '').trim();
  if (!model) return [];
  const matched = selects.filter(select => select.value === model && select.options.length > 0);
  const best = _.maxBy(matched, select => select.options.length);
  return best ? clean(best.options) : [];
}

function readTavernSelects(): ModelSelect[] {
  const page: Window = window.parent ?? window;
  const nodes = page.document.querySelectorAll<HTMLSelectElement>('select[id^="model_"][id$="_select"]');
  return [...nodes].map(node => ({
    id: node.id,
    value: String(node.value ?? ''),
    options: [...node.options].map(option => String(option.value ?? '')).filter(Boolean),
  }));
}

/**
 * 按接口设置读取模型列表。
 * @throws 读不到时抛出说明原因的错误（给玩家看）。
 */
export async function fetchModelList(api: ExtraApi): Promise<string[]> {
  if (api.来源 === '自定义') {
    if (!api.接口地址.trim()) throw new Error('请先填写接口地址');
    return clean(await getModelList({ apiurl: api.接口地址, key: api.密钥 }));
  }
  if (api.来源 === '跟随酒馆') {
    const current = String((SillyTavern as any).getChatCompletionModel?.() ?? '');
    const models = pickModelOptions(readTavernSelects(), current);
    if (models.length === 0) {
      throw new Error('没有读到酒馆的模型列表：请先在酒馆的“API 连接”面板里连接成功（聊天补全），再点一次');
    }
    return models;
  }
  // 代理预设
  const name = api.代理预设.trim();
  if (!name) throw new Error('请先选择代理预设');
  const page: Window = window.parent ?? window;
  const selected = String(page.document.querySelector<HTMLSelectElement>('#openai_proxy_preset')?.value ?? '');
  const settings = (SillyTavern as any).chatCompletionSettings ?? {};
  const url = String(settings.reverse_proxy ?? '').trim();
  if (selected !== name || !url) {
    throw new Error(
      `酒馆不向脚本公开代理预设的地址。请先在酒馆的“API 连接”面板里选中代理预设“${name}”，再点一次；或者手动填写模型名`,
    );
  }
  return clean(await getModelList({ apiurl: url, key: String(settings.proxy_password ?? '') }));
}
