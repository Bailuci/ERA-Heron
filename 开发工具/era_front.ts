/*
 * 修改声明（AFPL 第 2(c)(i) 条）：本文件由 Bailuci 新增。
 * 日期：2026-12-21
 * 目的：同层前端的共用工具：建楼、删楼并等 ERA 算完，正文之外单独问一次模型
 * 原项目：RockingSisyphus/ERA-EfficientRollbackArchitecture，修改记录见仓库根目录的 更新日志.md
 */
/**
 * 同层前端 (自己建楼、自己调用 `generate()` 的界面) 反复要写的几件事. 只用酒馆助手与 `Era` 的公开接口,
 * 需要 ERA-Heron 2.0.4 以上 (`Era.sync`). 与 `era.ts` 一样复制到项目里使用: `import { appendFloor } from '@util/era_front'`.
 */

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

// ---------------------------------------------------------------- 楼层

/** 等 ERA 算完某一楼, 返回那一楼处理完之后的变量. 一直算不出来时抛出说明原因的错误 */
export async function waitForFloor(message_id: number, timeout = 15000): Promise<Era.Snapshot> {
  await waitGlobalInitialized('Era');
  const deadline = Date.now() + timeout;
  let reason: unknown;
  do {
    try {
      await Era.sync('auto');
      return await Era.getVarsAt(message_id);
    } catch (error) {
      reason = error;
      await sleep(150);
    }
  } while (Date.now() < deadline);
  throw new Error(`ERA 没有在限定时间内处理第 ${message_id} 楼: ${String((reason as any)?.message ?? reason)}`);
}

/**
 * 在末尾追加一楼, 等 ERA 执行完其中的指令, 返回那一楼的变量 (`message_id` 是新楼的楼层号).
 * @param options.onCreated 楼已经建好、还没等 ERA 时调用: 之后即使出错, 也知道楼已经在聊天里了
 */
export async function appendFloor(
  role: 'user' | 'assistant',
  message: string,
  options: { onCreated?: (message_id: number) => void; timeout?: number } = {},
): Promise<Era.Snapshot> {
  await createChatMessages([{ role, message }]);
  const message_id = getLastMessageId();
  options.onCreated?.(message_id);
  return waitForFloor(message_id, options.timeout);
}

/**
 * 删掉几楼, 并让 ERA 把变量回滚到删除之后的样子. 酒馆助手删楼不会通知 ERA, 只删不同步时变量不会变.
 * 这些楼的分步更新还在跑时先取消. 从后往前一楼一楼删: 一次删多楼时酒馆助手会读到已经不存在的楼层
 */
export async function deleteFloors(message_ids: number[]): Promise<void> {
  const ids = _.uniq(message_ids).sort((a, b) => b - a);
  if (ids.length === 0) {
    return;
  }
  await waitGlobalInitialized('Era');
  if (Era.extra.status().running.length > 0) {
    for (const message_id of ids) {
      try {
        Era.extra.abort(message_id);
      } catch {
        // 这一楼还没有 MK, 不会有正在进行的分步更新
      }
    }
  }
  for (const message_id of ids) {
    await deleteChatMessages([message_id]);
  }
  await Era.sync('auto');
}

// ---------------------------------------------------------------- 单独问一次模型

/** 用哪个接口、哪个模型、经不经过预设. 建议存在本机 (见 `loadModelChoice`), 不要写进角色卡和聊天: 里面可能有密钥 */
export type ModelChoice = {
  /** 跟随酒馆当前的连接、用酒馆里存好的代理预设, 或自己填地址 */
  source: '跟随酒馆' | '代理预设' | '自定义';
  proxy: string;
  url: string;
  key: string;
  /** 模型名; 空着时用接口当前的模型 */
  model: string;
  /** 预设里启用的条目按 “聊天记录” 前后放在提示词两边 (破限、文风); 角色、世界书、聊天记录不带 */
  preset: '不使用' | '当前预设' | '指定预设';
  preset_name: string;
  stream: boolean;
};

export const DEFAULT_MODEL_CHOICE: Readonly<ModelChoice> = Object.freeze({
  source: '跟随酒馆',
  proxy: '',
  url: '',
  key: '',
  model: '',
  preset: '不使用',
  preset_name: '',
  stream: false,
});

/** 整理一份设置: 缺的、认不出的项用默认值 */
export function parseModelChoice(raw: unknown): ModelChoice {
  const value = _.isPlainObject(raw) ? (raw as Record<string, unknown>) : {};
  const text = (key: string) => (typeof value[key] === 'string' ? (value[key] as string).trim() : '');
  const one = <T extends string>(key: string, options: readonly T[]): T =>
    options.includes(value[key] as T) ? (value[key] as T) : options[0];
  return {
    source: one('source', ['跟随酒馆', '代理预设', '自定义'] as const),
    proxy: text('proxy'),
    url: text('url'),
    key: text('key'),
    model: text('model'),
    preset: one('preset', ['不使用', '当前预设', '指定预设'] as const),
    preset_name: text('preset_name'),
    stream: value.stream === true,
  };
}

/** 从这台设备的浏览器里读设置. `storage_key` 带上卡名, 例如 `蜃湾:side-model` */
export function loadModelChoice(storage_key: string): ModelChoice {
  try {
    return parseModelChoice(JSON.parse(localStorage.getItem(storage_key) ?? 'null'));
  } catch {
    return { ...DEFAULT_MODEL_CHOICE };
  }
}

/** 存回本机; 与默认值相同时不留记录. 浏览器不让存时返回 `false` */
export function saveModelChoice(storage_key: string, choice: ModelChoice): boolean {
  try {
    const value = parseModelChoice(choice);
    if (_.isEqual(value, DEFAULT_MODEL_CHOICE)) {
      localStorage.removeItem(storage_key);
    } else {
      localStorage.setItem(storage_key, JSON.stringify(value));
    }
    return true;
  } catch {
    return false;
  }
}

type RolePrompt = { role: 'system' | 'user' | 'assistant'; content: string };

/** 转换成 `generateRaw` 的 `custom_api`; 完全跟随酒馆时为空对象 */
function toCustomApi(choice: ModelChoice): Record<string, any> {
  const model = choice.model ? { model: choice.model } : {};
  if (choice.source === '代理预设' && choice.proxy) {
    return { proxy_preset: choice.proxy, ...model };
  }
  if (choice.source === '自定义' && choice.url) {
    return { apiurl: choice.url, ...(choice.key ? { key: choice.key } : {}), source: 'openai', ...model };
  }
  return model;
}

/** 预设里启用的条目与生成参数; 角色、世界书、聊天记录这些占位条目没有正文, 自然不会带上 */
function presetParts(choice: ModelChoice): {
  before: RolePrompt[];
  after: RolePrompt[];
  params: Record<string, number>;
} {
  const before: RolePrompt[] = [];
  const after: RolePrompt[] = [];
  if (choice.preset === '不使用') {
    return { before, after, params: {} };
  }
  const own = choice.preset === '指定预设' && choice.preset_name !== '';
  const preset = getPreset(own ? choice.preset_name : 'in_use');
  const history = preset.prompts.findIndex(prompt => prompt.id === 'chatHistory');
  preset.prompts.forEach((prompt: any, index: number) => {
    const content = String(prompt.content ?? '').trim();
    if (!prompt.enabled || !content) {
      return;
    }
    const late = prompt.position?.type === 'in_chat' || (history >= 0 && index > history);
    (late ? after : before).push({ role: prompt.role ?? 'system', content });
  });
  // 当前预设的参数本来就会用上; 指定别的预设时带上它的
  const params = own
    ? _.pickBy(
        {
          temperature: preset.settings?.temperature,
          top_p: preset.settings?.top_p,
          max_tokens: preset.settings?.max_completion_tokens,
        },
        value => typeof value === 'number' && Number.isFinite(value),
      )
    : {};
  return { before, after, params: params as Record<string, number> };
}

/** 去掉回复里的思考块: 成对的、丢了开头只剩结束标签的、没写完没有结束标签的 */
export function stripThinking(text: string, tags: readonly string[] = ['think', 'thinking']): string {
  const names = tags.map(_.escapeRegExp).join('|');
  let result = String(text ?? '').replace(new RegExp(`<(${names})(?:\\s[^>]*)?>[\\s\\S]*?</\\1\\s*>`, 'gi'), '');
  const stray = [...result.matchAll(new RegExp(`</(?:${names})\\s*>`, 'gi'))].pop();
  if (stray) {
    result = result.slice(stray.index! + stray[0].length);
  }
  const open = result.search(new RegExp(`<(?:${names})(?:\\s[^>]*)?>`, 'i'));
  return open >= 0 ? result.slice(0, open) : result;
}

export type AskRequest = {
  /** 要求 */
  system: string;
  /** 材料: 要它看的内容. 变量用 `Era.getCurrentVars()` 取, 只放需要的几项 */
  input: string;
  /** 用来中途停止: `stopGenerationById(id)` */
  id?: string;
  /** 流式时每收到一段就调用, 参数是到目前为止的全文 */
  onStream?: (text: string) => void;
};

/**
 * 正文之外单独问一次模型 (传讯、日报、总结), 返回去掉思考块的回复. 只发给出的要求和材料, 不带世界书与聊天记录,
 * 不建楼, 不改变量, ERA 的条目过滤器和分步更新也不会因为它运行.
 * 结果要长期保留的话写进楼层正文或用 `Era.commit` 写进变量, 否则删楼、滑动之后会对不上.
 * @throws 请求失败、或模型返回空内容时
 */
export async function askModel(request: AskRequest, choice: ModelChoice = DEFAULT_MODEL_CHOICE): Promise<string> {
  const { before, after, params } = presetParts(choice);
  const custom_api = { ...params, ...toCustomApi(choice) };
  const id = request.id ?? `era_ask_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  let streamed = '';
  const listener =
    choice.stream && request.onStream
      ? eventOn(iframe_events.STREAM_TOKEN_RECEIVED_FULLY, (text: string, from: string) => {
          if (from === id) {
            streamed = text;
            request.onStream!(text);
          }
        })
      : null;
  try {
    const raw = await generateRaw({
      generation_id: id,
      user_input: request.input,
      should_stream: choice.stream,
      should_silence: true,
      ordered_prompts: [...before, { role: 'system', content: request.system }, 'user_input', ...after],
      ...(_.isEmpty(custom_api) ? {} : { custom_api }),
    });
    // 有的预设、代理会把流式输出截走, 返回值是空的: 用途中收到的全文
    const reply = stripThinking(String(raw ?? '').trim() || streamed).trim();
    if (!reply) {
      throw new Error(choice.stream ? '模型返回了空内容, 可以换成非流式再试' : '模型返回了空内容');
    }
    return reply;
  } finally {
    listener?.stop();
  }
}
