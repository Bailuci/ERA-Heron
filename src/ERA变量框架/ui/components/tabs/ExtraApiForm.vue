<!--
  修改声明（AFPL 第 2(c)(i) 条）：本文件由 Bailuci 新增。
  日期：2026-11-25 至 2026-11-26
  目的：面板：分步更新设置、重新解析、更新旧卡规则；重新设计面板（统一样式，移到分步更新页）；默认推荐跟随酒馆或代理预设，自定义接口时提示密钥风险
  2026-12-03 三种来源都可以读取模型列表，并从下拉列表里选择
  原项目：RockingSisyphus/ERA-EfficientRollbackArchitecture，修改记录见仓库根目录的 更新日志.md
-->
<template>
  <fieldset class="xapi">
    <legend class="xapi__legend">
      <span>{{ title }}</span>
      <slot name="actions"></slot>
    </legend>
    <label class="xform-row">
      <span>来源</span>
      <select v-model="api.来源" class="era-select">
        <option value="跟随酒馆">跟随酒馆当前连接（推荐，ERA 不保存密钥）</option>
        <option value="代理预设">酒馆的代理预设（推荐，ERA 不保存密钥）</option>
        <option value="自定义">自定义接口（密钥保存在全局变量里）</option>
      </select>
    </label>
    <p v-if="api.来源 === '代理预设' && presets.length === 0" class="era-hint">
      还没有代理预设：在酒馆的“API 连接”面板里填好反向代理地址和密码后保存为代理预设，这里就能选择。
    </p>
    <label v-if="api.来源 === '代理预设'" class="xform-row">
      <span>代理预设</span>
      <select v-model="api.代理预设" class="era-select">
        <option v-for="name in presets" :key="name" :value="name">{{ name }}</option>
      </select>
    </label>
    <template v-if="api.来源 === '自定义'">
      <label class="xform-row">
        <span>接口地址</span>
        <input v-model.trim="api.接口地址" class="era-input" placeholder="https://…/v1" />
      </label>
      <label class="xform-row">
        <span>密钥</span>
        <input v-model.trim="api.密钥" type="password" autocomplete="off" class="era-input" />
      </label>
      <p class="era-hint xapi__warn">
        密钥会保存在酒馆的全局变量里，其他角色卡的脚本和前端界面都能读到（存到浏览器本地也一样）。更推荐用“酒馆的代理预设”：密钥只保存在酒馆自己的设置里。
      </p>
    </template>
    <label v-if="api.来源 !== '跟随酒馆'" class="xform-row">
      <span>接口类型</span>
      <input v-model.trim="api.接口类型" class="era-input" placeholder="openai" />
    </label>
    <label class="xform-row">
      <span>模型</span>
      <span class="xapi__model">
        <input
          v-model.trim="api.模型"
          class="era-input"
          :placeholder="api.来源 === '跟随酒馆' ? '留空则与剧情相同' : '模型名'"
        />
        <button class="era-btn era-btn--sm" :disabled="fetching" @click.prevent.stop="fetchModels">
          <span v-if="fetching" class="era-spinner"></span>读取列表
        </button>
      </span>
    </label>
    <div v-if="models.length > 0" class="xform-row xapi__pick-row">
      <span class="xapi__pick-label">从列表选择</span>
      <div class="xapi__pick">
        <button
          type="button"
          class="era-select xapi__pick-btn"
          :aria-expanded="open"
          @click.prevent.stop="open = !open"
        >
          <span class="xapi__pick-text">{{ pickedLabel }}</span>
          <span class="xapi__pick-arrow" :class="{ 'xapi__pick-arrow--open': open }"></span>
        </button>
        <div v-if="open" class="xapi__list era-scroll" role="listbox">
          <button
            v-for="item in choices"
            :key="item.value"
            type="button"
            role="option"
            class="xapi__item"
            :class="{ 'xapi__item--on': item.value === api.模型 }"
            :aria-selected="item.value === api.模型"
            @click.prevent.stop="pickModel(item.value)"
          >
            {{ item.label }}
          </button>
        </div>
      </div>
    </div>
  </fieldset>
</template>

<script setup lang="ts">
import toastr from 'toastr';
import { computed, ref, watch } from 'vue';
import type { ExtraApi } from '../../../extra/config';
import { fetchModelList } from '../../model_list';

defineProps<{ title: string }>();
const api = defineModel<ExtraApi>({ required: true });

const models = ref<string[]>([]);
const presets = ref<string[]>([]);
const fetching = ref(false);
/** 模型列表是否展开。用面板自己的列表，不用浏览器原生下拉框：原生的弹出层不跟随面板主题。 */
const open = ref(false);
try {
  presets.value = getProxyPresetNames();
} catch {
  // 旧版酒馆助手没有该接口
}

async function fetchModels() {
  fetching.value = true;
  try {
    models.value = await fetchModelList(api.value);
    open.value = true;
    toastr.success(`共 ${models.value.length} 个模型，可以在下面的列表里选择。`, '读取成功');
  } catch (error: any) {
    toastr.error(String(error?.message ?? error), '读取模型列表失败');
  } finally {
    fetching.value = false;
  }
}

// 换了来源、预设或地址，原来读到的列表就不是这个接口的了
watch(
  () => [api.value.来源, api.value.代理预设, api.value.接口地址],
  () => {
    models.value = [];
    open.value = false;
  },
);

const emptyLabel = computed(() => (api.value.来源 === '跟随酒馆' ? '（留空：与剧情相同）' : '（请选择）'));
const choices = computed(() => [
  { value: '', label: emptyLabel.value },
  ...models.value.map(model => ({ value: model, label: model })),
]);
const pickedLabel = computed(() => (models.value.includes(api.value.模型) ? api.value.模型 : emptyLabel.value));

function pickModel(model: string) {
  api.value.模型 = model;
  open.value = false;
}
</script>

<style>
.era-root .xapi {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  margin: 0;
  padding: 10px 12px 12px;
  border: 1px solid var(--era-line);
  border-radius: var(--era-radius-sm);
}
.era-root .xapi__legend {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 4px;
  font-size: 12px;
  font-weight: 700;
}
.era-root .xapi__model {
  display: flex;
  gap: 6px;
  min-width: 0;
}
.era-root .xapi__model .era-input {
  flex: 1;
  min-width: 0;
}
.era-root .xapi__model .era-btn {
  height: 32px;
}
.era-root .xapi__pick {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}
.era-root .xapi .xapi__pick-row {
  align-items: start;
}
.era-root .xapi__pick-label {
  line-height: 32px;
}
.era-root .xapi .xapi__pick-btn {
  display: flex;
  align-items: center;
  gap: 8px;
  padding-right: 10px;
  text-align: left;
  cursor: pointer;
}
.era-root .xapi__pick-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.era-root .xapi__pick-arrow {
  flex: none;
  display: block;
  width: 7px;
  height: 7px;
  margin-top: -3px;
  border-right: 1.5px solid var(--era-muted);
  border-bottom: 1.5px solid var(--era-muted);
  transform: rotate(45deg);
  transition: transform 0.15s ease;
}
.era-root .xapi__pick-arrow--open {
  margin-top: 3px;
  transform: rotate(-135deg);
}
.era-root .xapi__list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-height: 232px;
  padding: 4px;
  border: 1px solid var(--era-line-strong);
  border-radius: var(--era-radius-sm);
  background: var(--era-surface);
}
.era-root .xapi__item {
  flex: none;
  display: block;
  width: 100%;
  padding: 6px 8px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--era-text);
  font-size: 13px;
  line-height: 1.4;
  text-align: left;
  overflow-wrap: anywhere;
  cursor: pointer;
  box-shadow: none;
}
.era-root .xapi__item:hover {
  background: var(--era-hover);
}
.era-root .xapi__item--on,
.era-root .xapi__item--on:hover {
  background: var(--era-accent-soft);
  color: var(--era-accent);
  font-weight: 600;
}
.era-root .xapi__warn {
  color: var(--era-warn, #b7791f);
}
</style>
