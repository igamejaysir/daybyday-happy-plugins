<template>
  <div class="setup-view">
    <div class="setup-container">
      <h1 class="setup-title">🧠 记忆大脑 · 初始配置</h1>
      <a-steps :current="currentStep + 1" class="setup-steps">
        <a-step title="环境检测" />
        <a-step title="Vault 设置" />
        <a-step title="API 配置" />
        <a-step title="确认创建" />
      </a-steps>

      <!-- Step 0: Environment -->
      <div v-if="currentStep === 0" class="step-content">
        <a-card title="外部依赖检测">
          <a-space direction="vertical" fill style="width: 100%">
            <a-descriptions :column="1" bordered size="small">
              <a-descriptions-item label="Bun 运行时">
                <a-tag :color="env.bun?.available ? 'green' : 'red'">{{ env.bun?.available ? env.bun.version : '未检测到' }}</a-tag>
              </a-descriptions-item>
              <a-descriptions-item label="Obsidian CLI">
                <a-tag :color="env.obsidian?.available ? 'green' : 'red'">{{ env.obsidian?.available ? env.obsidian.path : '未安装' }}</a-tag>
                <div v-if="!env.obsidian?.available" class="hint">请在 Obsidian 桌面应用设置中启用 CLI</div>
              </a-descriptions-item>
              <a-descriptions-item label="Chroma 服务">
                <div class="chroma-row">
                  <a-input v-model="chromaAddr" placeholder="host:port" style="width: 200px" @change="chromaChecked = false" />
                  <a-button type="primary" size="small" :loading="chromaChecking" @click="checkChroma">检测连接</a-button>
                  <a-tag v-if="chromaChecked" :color="env.chroma?.available ? 'green' : 'red'">{{ env.chroma?.available ? '已连接' : '无法连接' }}</a-tag>
                </div>
              </a-descriptions-item>
              <a-descriptions-item label="SQLite">
                <a-tag color="green">内置</a-tag>
              </a-descriptions-item>
            </a-descriptions>
          </a-space>
        </a-card>
        <div class="step-actions">
          <a-button type="primary" :disabled="!envAllPass" @click="currentStep = 1">下一步</a-button>
        </div>
      </div>

      <!-- Step 1: Vault -->
      <div v-if="currentStep === 1" class="step-content">
        <a-card title="Obsidian Vault 设置">
          <a-form :model="form" layout="vertical">
            <a-form-item label="Vault 安装目录">
              <div class="dir-picker">
                <a-input v-model="form.vaultDir" placeholder="~/ObsidianVaults" />
                <a-button type="primary" @click="openDirPicker">浏览</a-button>
              </div>
            </a-form-item>
            <a-form-item label="Vault 名称">
              <a-input v-model="form.vaultName" placeholder="记忆大脑" />
            </a-form-item>
            <a-form-item label="预览路径">
              <a-typography-text type="secondary">{{ vaultPreview }}</a-typography-text>
            </a-form-item>
          </a-form>
        </a-card>
        <div class="step-actions">
          <a-button @click="currentStep = 0">上一步</a-button>
          <a-button type="primary" :disabled="!form.vaultDir || !form.vaultName" @click="currentStep = 2">下一步</a-button>
        </div>
      </div>

      <!-- Step 2: API -->
      <div v-if="currentStep === 2" class="step-content">
        <a-card title="Embedding API 配置">
          <a-form :model="form" layout="vertical">
            <a-form-item label="API Base URL"><a-input v-model="form.embedding.apiBase" placeholder="http://localhost:11434/v1" /></a-form-item>
            <a-form-item label="模型"><a-input v-model="form.embedding.model" placeholder="bge-m3" /></a-form-item>
            <a-form-item label="API Key"><a-input-password v-model="form.embedding.apiKey" /></a-form-item>
          </a-form>
        </a-card>
        <a-card title="Agent API 配置" style="margin-top: 16px">
          <a-form :model="form" layout="vertical">
            <a-form-item label="API Base URL"><a-input v-model="form.agent.apiBase" placeholder="https://open.bigmodel.cn/api/coding/paas/v4" /></a-form-item>
            <a-form-item label="模型"><a-input v-model="form.agent.model" placeholder="glm-5.1" /></a-form-item>
            <a-form-item label="API Key"><a-input-password v-model="form.agent.apiKey" /></a-form-item>
          </a-form>
        </a-card>
        <div class="step-actions">
          <a-button @click="currentStep = 1">上一步</a-button>
          <a-button type="primary" :disabled="!apiAllFilled" @click="currentStep = 3">下一步</a-button>
        </div>
      </div>

      <!-- Step 3: Confirm -->
      <div v-if="currentStep === 3" class="step-content">
        <a-card title="配置确认">
          <a-descriptions :column="1" bordered size="small">
            <a-descriptions-item label="Vault 路径">{{ vaultPreview }}</a-descriptions-item>
            <a-descriptions-item label="Embedding">{{ form.embedding.model }} @ {{ form.embedding.apiBase }}</a-descriptions-item>
            <a-descriptions-item label="Agent">{{ form.agent.model }} @ {{ form.agent.apiBase }}</a-descriptions-item>
          </a-descriptions>
        </a-card>
        <div class="step-actions">
          <a-button @click="currentStep = 2">上一步</a-button>
          <a-button type="primary" :loading="submitting" @click="submit">确认创建</a-button>
        </div>
      </div>

      <!-- 目录选择弹窗 -->
      <a-modal v-model:visible="dirPickerVisible" title="选择目录" :footer="false" :width="520" unmount-on-close>
        <div class="dir-modal">
          <div class="dir-modal-path">
            <a-tag size="large">{{ dirPickerPath }}</a-tag>
          </div>
          <div class="dir-modal-list">
            <div class="dir-modal-item dir-modal-up" @click="dirPickerUp">
              <icon-arrow-up /> 返回上级目录
            </div>
            <div
              v-for="d in dirPickerDirs"
              :key="d"
              class="dir-modal-item"
              @click="dirPickerEnter(d)"
            >
              <icon-folder /> {{ d }}
            </div>
            <div v-if="dirPickerDirs.length === 0" class="dir-modal-empty">
              （当前目录没有子目录）
            </div>
          </div>
          <div class="dir-modal-footer">
            <a-button @click="dirPickerVisible = false">取消</a-button>
            <a-button type="primary" @click="confirmDirPicker">选择此目录</a-button>
          </div>
        </div>
      </a-modal>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, onMounted } from 'vue';
import { IconFolder, IconArrowUp } from '@arco-design/web-vue/es/icon';
import { api } from '../api/index.js';

const emit = defineEmits(['done']);

const currentStep = ref(0);
const submitting = ref(false);
const chromaChecking = ref(false);
const chromaChecked = ref(false);

const env = ref({});

// 目录选择器状态
const dirPickerVisible = ref(false);
const dirPickerPath = ref('');
const dirPickerDirs = ref([]);

const chromaAddr = ref('localhost:8000');

const form = ref({
  vaultDir: '',
  vaultName: '记忆大脑',
  embedding: { apiBase: 'http://localhost:11434/v1', model: 'bge-m3', apiKey: '' },
  agent: { apiBase: 'https://open.bigmodel.cn/api/coding/paas/v4', model: 'glm-5.1', apiKey: '' },
});

const vaultPreview = computed(() => {
  const dir = form.value.vaultDir.replace(/^~/, '~');
  return dir ? `${dir}/${form.value.vaultName}` : '';
});

const envAllPass = computed(() => env.value.bun?.available && env.value.obsidian?.available && env.value.chroma?.available);

const apiAllFilled = computed(() =>
  form.value.embedding.apiBase && form.value.embedding.model && form.value.embedding.apiKey &&
  form.value.agent.apiBase && form.value.agent.model && form.value.agent.apiKey
);

onMounted(async () => {
  await refreshEnv();
});

async function refreshEnv() {
  try {
    const [host, port] = chromaAddr.value.split(':');
    env.value = await api.getEnvStatus(host, port);
  } catch {}
}

async function checkChroma() {
  chromaChecking.value = true;
  const [host, port] = chromaAddr.value.split(':');
  try {
    env.value = await api.getEnvStatus(host, port || '8000');
  } catch {}
  chromaChecked.value = true;
  chromaChecking.value = false;
}

// ---- 目录选择器 ----
async function openDirPicker() {
  dirPickerPath.value = form.value.vaultDir || '~';
  await loadDirList(dirPickerPath.value);
  dirPickerVisible.value = true;
}

async function loadDirList(dirPath) {
  try {
    const result = await api.browseFs(dirPath);
    dirPickerPath.value = result.path;
    dirPickerDirs.value = result.dirs || [];
  } catch (e) {
    dirPickerDirs.value = [];
  }
}

function dirPickerEnter(dirName) {
  const newPath = dirPickerPath.value === '/' ? `/${dirName}` : `${dirPickerPath.value}/${dirName}`;
  loadDirList(newPath);
}

function dirPickerUp() {
  const parent = dirPickerPath.value.split('/').slice(0, -1).join('/') || '/';
  loadDirList(parent);
}

function confirmDirPicker() {
  form.value.vaultDir = dirPickerPath.value;
  dirPickerVisible.value = false;
}

async function submit() {
  submitting.value = true;
  try {
    const vaultPath = form.value.vaultDir.replace(/^~/, '~') + '/' + form.value.vaultName;
    const [host, port] = chromaAddr.value.split(':');
    await api.setup({
      vaultPath: vaultPath.replace('~', '~'),
      vaultName: form.value.vaultName,
      embedding: form.value.embedding,
      agent: form.value.agent,
      chroma: { host: host || 'localhost', port: port || '8000' },
    });
    emit('done');
  } catch (e) {
    console.error('Setup failed:', e);
  }
  submitting.value = false;
}
</script>

<style scoped>
.setup-view { height: 100vh; overflow-y: auto; background: #f5f5f5; display: flex; justify-content: center; }
.setup-container { max-width: 720px; width: 100%; padding: 40px 24px; }
.setup-title { font-size: 22px; text-align: center; margin-bottom: 32px; }
.setup-steps { margin-bottom: 32px; }
.step-content { margin-top: 24px; }
.step-actions { display: flex; justify-content: flex-end; gap: 12px; margin-top: 24px; padding-bottom: 40px; }
.dir-picker { display: flex; gap: 8px; }
.hint { font-size: 12px; color: #999; margin-top: 4px; }
.chroma-row { display: flex; gap: 8px; align-items: center; }

/* 步骤条 — 让当前步骤视觉更突出 */
.setup-steps :deep(.arco-steps-item-process .arco-steps-item-icon) {
  background-color: rgb(var(--arcoblue-6)) !important;
  border-color: rgb(var(--arcoblue-6)) !important;
  color: #fff !important;
  box-shadow: 0 2px 8px rgba(22, 93, 255, 0.35);
}
.setup-steps :deep(.arco-steps-item-process .arco-steps-item-title) {
  color: rgb(var(--arcoblue-6)) !important;
  font-weight: 600;
}

/* 目录选择弹窗 */
.dir-modal { display: flex; flex-direction: column; gap: 16px; }
.dir-modal-path { padding: 8px 0; }
.dir-modal-path .arco-tag { font-family: monospace; font-size: 13px; }
.dir-modal-list {
  max-height: 360px;
  overflow-y: auto;
  border: 1px solid var(--color-border-2);
  border-radius: 4px;
  padding: 4px 0;
}
.dir-modal-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 16px;
  cursor: pointer;
  color: var(--color-text-1);
  font-size: 14px;
}
.dir-modal-item:hover {
  background-color: var(--color-fill-2);
}
.dir-modal-item.dir-modal-up {
  color: var(--color-text-3);
  border-bottom: 1px solid var(--color-border-1);
  margin-bottom: 4px;
}
.dir-modal-item .arco-icon { color: rgb(var(--arcoblue-6)); }
.dir-modal-item.dir-modal-up .arco-icon { color: var(--color-text-3); }
.dir-modal-empty { padding: 24px 16px; color: var(--color-text-3); text-align: center; }
.dir-modal-footer { display: flex; justify-content: flex-end; gap: 12px; padding-top: 8px; border-top: 1px solid var(--color-border-1); }
</style>
