/*
 * 修改声明（AFPL 第 2(c)(i) 条）：本文件由 Bailuci 新增。
 * 日期：2026-12-07
 * 目的：面板“关于”页的检查更新：查最新版本、读两个版本之间的更新日志、把脚本里的导入地址换成新版本
 * 原项目：RockingSisyphus/ERA-EfficientRollbackArchitecture，修改记录见仓库根目录的 更新日志.md
 */
/**
 * @file ERA 变量框架 - 检查更新
 * @description
 * ERA 是酒馆助手脚本，通常只有一行 `import '…/ERA-Heron@vX.Y.Z/artifact/bundle.js'`。
 * “更新”就是把这一行里的版本号换成新的；酒馆助手发现脚本内容变了会重新加载它。
 * 只有玩家点了“更新”才会改，不会自动换版本。
 */
'use strict';

import { compareVersions } from '../core/version';
import { ERA_VERSION } from '../utils/constants';

/** jsDelivr 的几个域名，按顺序尝试。 */
export const UPDATE_HOSTS = ['testingcf.jsdelivr.net', 'fastly.jsdelivr.net', 'cdn.jsdelivr.net'];
const REPO = 'gh/Bailuci/ERA-Heron';
const IMPORT_RE = /(\/gh\/Bailuci\/ERA-Heron@)v?\d+\.\d+\.\d+(\/artifact\/bundle\.js)/g;
const VERSION_RE = /^\d+\.\d+\.\d+$/;
const TIMEOUT_MS = 8000;

export const bundleUrl = (version: string, host = UPDATE_HOSTS[0]): string =>
  `https://${host}/${REPO}@v${version}/artifact/bundle.js`;
export const importLine = (version: string, host = UPDATE_HOSTS[0]): string => `import '${bundleUrl(version, host)}';`;

/**
 * 把脚本内容里固定版本的导入地址换成 `version`。
 * @returns 新内容；脚本不是这种写法（粘贴了全文、用了 `@main` 等）时返回 `null`。
 */
export function rewriteImport(content: string, version: string): string | null {
  const text = String(content ?? '');
  if (!VERSION_RE.test(version) || !new RegExp(IMPORT_RE.source).test(text)) return null;
  return text.replace(new RegExp(IMPORT_RE.source, 'g'), `$1v${version}$2`);
}

/** 脚本内容里导入地址用的域名，更新时优先用它检查新版本是否已经可以下载。 */
export function importHost(content: string): string | null {
  const match = String(content ?? '').match(/https:\/\/([a-z0-9.-]+)\/gh\/Bailuci\/ERA-Heron@/i);
  return match ? match[1].toLowerCase() : null;
}

/** 脚本名里带的版本号去掉：`ERA-Heron 2.0.12` → `ERA-Heron`；别的名字不动。 */
export function cleanScriptName(name: string): string {
  return /^ERA-Heron\s+v?\d+\.\d+\.\d+$/.test(String(name ?? '').trim()) ? 'ERA-Heron' : name;
}

/**
 * 从更新日志里取出比 `from` 新、不超过 `to` 的各节，原样拼在一起（新的在前）。
 * 更新日志的每一节以 `## X.Y.Z` 开头。
 */
export function changelogBetween(markdown: string, from: string, to: string): string {
  const sections: string[] = [];
  let current: string[] | null = null;
  for (const line of String(markdown ?? '')
    .replace(/\r\n/g, '\n')
    .split('\n')) {
    const heading = line.match(/^## (\d+\.\d+\.\d+)\b/);
    if (heading) {
      const version = heading[1];
      const wanted = compareVersions(version, from) > 0 && compareVersions(version, to) <= 0;
      current = wanted ? [line] : null;
      if (current) sections.push('');
      continue;
    }
    if (/^#{1,2} /.test(line)) current = null;
    if (current) current.push(line);
    if (current) sections[sections.length - 1] = current.join('\n').trim();
  }
  return sections.filter(Boolean).join('\n\n');
}

/** 把更新日志的 Markdown 变成适合直接显示的纯文本（面板不渲染 Markdown）。 */
export function plainChangelog(markdown: string): string {
  return (
    String(markdown ?? '')
      .replace(/^## (.+)$/gm, '$1')
      .replace(/^### (.+)$/gm, '【$1】')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/^- /gm, '· ')
      // 小标题和它下面的第一行之间不留空行
      .replace(/^(【.+】)\n+/gm, '$1\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  );
}

async function request(url: string, init: RequestInit = {}): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    return await fetch(url, { cache: 'no-store', ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export interface UpdateInfo {
  current: string;
  /** 可以下载的最新版本；没有更新时与 `current` 相同。 */
  latest: string;
  hasUpdate: boolean;
  /** 两个版本之间的更新日志（纯文本）；读不到时为空。 */
  notes: string;
  /** 查到这个版本的域名。 */
  host: string;
}

/** jsDelivr 的查询接口：返回最新的版本标签，缓存只有几分钟。 */
const RESOLVE_URL = 'https://data.jsdelivr.com/v1/packages/gh/Bailuci/ERA-Heron/resolved';

/** 最新版本号：先问查询接口，问不到再读主分支的 `package.json`。 */
async function latestVersion(hosts: string[]): Promise<string> {
  const sources = [RESOLVE_URL, ...hosts.map(host => `https://${host}/${REPO}@main/package.json`)];
  let lastError: unknown = new Error('没有可用的地址');
  for (const url of sources) {
    try {
      const response = await request(url);
      if (!response.ok) throw new Error(`${new URL(url).host} 返回 ${response.status}`);
      const version = String((await response.json())?.version ?? '').replace(/^v/, '');
      if (!VERSION_RE.test(version)) throw new Error(`${new URL(url).host} 返回的版本号无法识别`);
      return version;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

/**
 * 查最新版本。主分支的版本号会比标签早几分钟出现，镜像也可能还没同步，
 * 所以还要确认这个版本的 `bundle.js` 已经可以下载，否则当作没有更新。
 * @param preferHost 优先尝试的域名（脚本当前用的那个）。
 * @throws 访问不了时抛出错误（给玩家看）。
 */
export async function checkUpdate(preferHost?: string | null): Promise<UpdateInfo> {
  const hosts = _.uniq([preferHost, ...UPDATE_HOSTS].filter((host): host is string => !!host));
  let latest: string;
  try {
    latest = await latestVersion(hosts);
  } catch (error: any) {
    throw new Error(`检查更新失败：${String(error?.message ?? error)}。请确认能访问 jsDelivr`);
  }
  const none: UpdateInfo = { current: ERA_VERSION, latest: ERA_VERSION, hasUpdate: false, notes: '', host: hosts[0] };
  if (!(compareVersions(latest, ERA_VERSION) > 0)) return none;
  for (const host of hosts) {
    try {
      const bundle = await request(bundleUrl(latest, host), { method: 'HEAD' });
      if (!bundle.ok) continue;
      let notes = '';
      try {
        const log = await request(`https://${host}/${REPO}@v${latest}/${encodeURIComponent('更新日志.md')}`);
        if (log.ok) notes = plainChangelog(changelogBetween(await log.text(), ERA_VERSION, latest));
      } catch {
        // 更新日志读不到不影响更新
      }
      return { current: ERA_VERSION, latest, hasUpdate: true, notes, host };
    } catch {
      // 换下一个域名
    }
  }
  return none;
}

type ScriptScope = 'character' | 'global' | 'preset';
const SCOPE_LABEL: Record<ScriptScope, string> = { character: '角色脚本', global: '全局脚本', preset: '预设脚本' };

interface OwnScript {
  scope: ScriptScope;
  label: string;
  name: string;
  content: string;
}

const walk = (trees: any[]): any[] => trees.flatMap(item => (item?.type === 'folder' ? (item.scripts ?? []) : [item]));

/** 找到正在运行的这份 ERA 脚本。找不到（酒馆助手太旧、脚本放在世界书里等）时返回 `null`。 */
export function findOwnScript(): OwnScript | null {
  let id: string;
  try {
    id = getScriptId();
  } catch {
    return null;
  }
  for (const scope of ['character', 'global', 'preset'] as const) {
    try {
      const script = walk(getScriptTrees({ type: scope })).find(item => item?.id === id);
      if (script) {
        return {
          scope,
          label: SCOPE_LABEL[scope],
          name: String(script.name ?? ''),
          content: String(script.content ?? ''),
        };
      }
    } catch {
      // 这个位置读不到就看下一个
    }
  }
  return null;
}

/**
 * 把正在运行的这份 ERA 脚本更新到 `version`：改写导入地址，脚本名里带版本号的话一并去掉。
 * 酒馆助手会随后重新加载脚本。
 * @throws 找不到脚本，或脚本不是在线导入的写法时抛出错误（给玩家看）。
 */
export async function applyUpdate(version: string): Promise<OwnScript> {
  const own = findOwnScript();
  const manual = `请手动把 ERA 脚本的内容换成：${importLine(version)}`;
  if (!own) throw new Error(`没有找到正在运行的 ERA 脚本。${manual}`);
  if (rewriteImport(own.content, version) === null) {
    throw new Error(`这份 ERA 脚本不是固定版本的在线导入写法，无法自动更新。${manual}`);
  }
  const id = getScriptId();
  const patch = (script: any) =>
    script?.id === id
      ? {
          ...script,
          content: rewriteImport(String(script.content ?? ''), version) ?? script.content,
          name: cleanScriptName(String(script.name ?? '')),
        }
      : script;
  await updateScriptTreesWith(
    trees =>
      trees.map((item: any) =>
        item?.type === 'folder' ? { ...item, scripts: (item.scripts ?? []).map(patch) } : patch(item),
      ),
    { type: own.scope },
  );
  return own;
}

const CHECK_KEY = 'era-heron:update-check';
const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

function storage(): Storage | null {
  try {
    return (window.parent ?? window).localStorage ?? window.localStorage;
  } catch {
    return null;
  }
}

/** 距离上一次自动检查是否已满一天；是的话记下这一次。 */
export function dueForAutoCheck(now = Date.now()): boolean {
  const store = storage();
  if (!store) return false;
  try {
    const last = Number(store.getItem(CHECK_KEY));
    if (Number.isFinite(last) && last > 0 && now - last < CHECK_INTERVAL_MS) return false;
    store.setItem(CHECK_KEY, String(now));
    return true;
  } catch {
    return false;
  }
}
