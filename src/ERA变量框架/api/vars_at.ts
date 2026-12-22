/*
 * 修改声明（AFPL 第 2(c)(i) 条）：本文件由 Bailuci 新增。
 * 日期：2026-11-26
 * 目的：新增按楼层读取变量的接口 Era.getVarsAt，让楼层状态栏能显示“那一楼当时”的值
 *       2026-12-21 新增 Era.getVarsRange：一次取一段楼层的变量
 * 原项目：RockingSisyphus/ERA-EfficientRollbackArchitecture，修改记录见仓库根目录的 更新日志.md
 */
/**
 * @file ERA 变量框架 - 按楼层读取变量
 * @description
 * 计算某一楼处理完之后的变量，结果与 `era:getSnapshotAtMId` / `era:getSnapshotAtMk` 相同，
 * 但直接返回 Promise，并且会先读取折叠日志的存档。只读，不写入任何数据。
 */
'use strict';

import { readMessageKey } from '../core/key/mk';
import { loadArchive } from '../core/log_archive';
import { getStatAfter } from '../core/simulate';
import { getStatsBetweenMKs } from '../core/snapshot';
import { SEL_PATH } from '../utils/constants';
import { unescapeEraData } from '../utils/data';
import { getEraData, removeMetaFields } from '../utils/era_data';
import { isUserMessage } from '../utils/message';

/** 楼层：消息 ID（可以用负数从末尾倒数）、MK，或 `{ message_id }` / `{ mk }`（同时给出时以 `mk` 为准）。 */
export type FloorRef = number | string | { mk?: string; message_id?: number };

export interface EraSnapshot {
  mk: string;
  message_id: number;
  is_user: boolean;
  /** 含 `$meta` 等内部字段。 */
  stat: any;
  /** 不含任何 `$` 开头的字段，适合展示。 */
  statWithoutMeta: any;
}

function parseFloorRef(where: FloorRef): { mk?: string; message_id?: number } {
  if (typeof where === 'number') return { message_id: where };
  if (typeof where === 'string') return { mk: where };
  if (_.isPlainObject(where)) return _.pick(where, ['mk', 'message_id']);
  return {};
}

/**
 * 某一楼处理完之后的变量。
 * @throws 楼层不存在、还没有计算到、或日志已折叠又没有存档时，Promise 失败并说明原因。
 */
export async function getVarsAt(where: FloorRef): Promise<EraSnapshot> {
  const ref = parseFloorRef(where);
  const messages: any[] = getChatMessages('0-{{lastMessageId}}', { include_swipes: true }) ?? [];
  const selectedMks: (string | null)[] = _.get(getEraData().meta, SEL_PATH, []);

  let mk: string;
  let message_id: number;
  if (typeof ref.mk === 'string' && ref.mk !== '') {
    mk = ref.mk;
    message_id = selectedMks.indexOf(mk);
    if (message_id === -1) throw new Error(`MK "${mk}" 不存在，或该回复当前没有显示`);
  } else if (Number.isInteger(ref.message_id)) {
    const msg = messages.at(ref.message_id!);
    if (!msg) throw new Error(`消息 ${ref.message_id} 不存在`);
    message_id = msg.message_id;
    mk = readMessageKey(msg);
    if (!mk || selectedMks[message_id] !== mk) throw new Error(`消息 ${message_id} 的变量还没有计算完成`);
  } else {
    throw new Error('请提供消息 ID（整数）或 MK');
  }

  const stat = await getStatAfter(mk);
  if (stat === null) throw new Error(`无法计算消息 ${message_id} 的变量：该楼的日志已折叠，且没有可用的存档`);
  const message = messages[message_id];
  return {
    mk,
    message_id,
    is_user: message ? isUserMessage(message) : false,
    stat: unescapeEraData(stat),
    statWithoutMeta: unescapeEraData(removeMetaFields(stat)),
  };
}

/**
 * 一段楼层（含两端）各自处理完之后的变量，按楼层先后排列。只沿日志推算一遍，比逐楼调用 `getVarsAt` 快得多。
 * 还没有计算到的楼层、日志已折叠又没有存档的楼层不在结果里。
 * @param pick 只留下需要的部分：对每一楼调用一次，返回值放进结果。聊天很长、变量很大时用它可以少占内存。
 * @throws 起点或终点不存在时 Promise 失败。
 */
export async function getVarsRange(from?: FloorRef, to?: FloorRef): Promise<EraSnapshot[]>;
export async function getVarsRange<T>(from: FloorRef, to: FloorRef, pick: (snapshot: EraSnapshot) => T): Promise<T[]>;
export async function getVarsRange(
  from: FloorRef = 0,
  to: FloorRef = -1,
  pick: (snapshot: EraSnapshot) => any = snapshot => snapshot,
): Promise<any[]> {
  const messages: any[] = getChatMessages('0-{{lastMessageId}}', { include_swipes: true }) ?? [];
  const { meta } = getEraData();
  const selectedMks: (string | null)[] = _.get(meta, SEL_PATH, []);
  const indexOf = (where: FloorRef): number => {
    const ref = parseFloorRef(where);
    if (typeof ref.mk === 'string' && ref.mk !== '') {
      const index = selectedMks.indexOf(ref.mk);
      if (index === -1) throw new Error(`MK "${ref.mk}" 不存在，或该回复当前没有显示`);
      return index;
    }
    if (!Number.isInteger(ref.message_id)) throw new Error('请提供消息 ID（整数）或 MK');
    const msg = messages.at(ref.message_id!);
    if (!msg) throw new Error(`消息 ${ref.message_id} 不存在`);
    return msg.message_id;
  };
  const start = indexOf(from);
  const end = indexOf(to);
  // 只算到与现在的聊天一致的楼层：刚换了 swipe、还没同步的楼层，日志是旧内容的
  const known = (i: number): boolean =>
    !!selectedMks[i] && !!messages[i] && readMessageKey(messages[i]) === selectedMks[i];
  let first = start;
  let last = end;
  while (first <= last && !known(first)) first++;
  while (last >= first && !known(last)) last--;
  if (first > last) return [];

  await loadArchive(meta);
  const snapshots = getStatsBetweenMKs(selectedMks[first]!, selectedMks[last]!) ?? [];
  const result: any[] = [];
  for (const { mk, stat } of snapshots) {
    const message_id = selectedMks.indexOf(mk);
    if (message_id < first || !known(message_id)) continue;
    const full: any = unescapeEraData(stat);
    result.push(
      pick({
        mk,
        message_id,
        is_user: isUserMessage(messages[message_id]),
        stat: full,
        statWithoutMeta: removeMetaFields(full),
      }),
    );
  }
  return result;
}
