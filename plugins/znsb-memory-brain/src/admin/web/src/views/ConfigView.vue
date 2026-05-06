<template>
  <div class="config-view">
    <div v-if="loading" class="loading">
      <a-spin size="32" />
    </div>
    <SetupView v-else-if="!hasConfig" @done="onSetupDone" />
    <div v-else class="config-panel">
      <header class="panel-header">
        <h1>记忆大脑 · 配置</h1>
        <nav class="nav-links">
          <a href="/admin/knowledge" class="nav-link">知识管理</a>
        </nav>
      </header>
      <div class="panel-body">
        <a-card title="环境状态" class="status-card">
          <a-descriptions :column="2" bordered size="small">
            <a-descriptions-item label="Bun">
              <a-tag :color="envStatus.bun?.available ? 'green' : 'red'">
                {{ envStatus.bun?.available ? envStatus.bun.version : '未检测到' }}
              </a-tag>
            </a-descriptions-item>
            <a-descriptions-item label="Obsidian CLI">
              <a-tag :color="envStatus.obsidian?.available ? 'green' : 'red'">
                {{ envStatus.obsidian?.available ? envStatus.obsidian.path : '未安装' }}
              </a-tag>
            </a-descriptions-item>
            <a-descriptions-item label="Chroma">
              <a-tag :color="envStatus.chroma?.available ? 'green' : 'red'">
                {{ envStatus.chroma?.available ? `${envStatus.chroma.host}:${envStatus.chroma.port}` : '未连接' }}
              </a-tag>
            </a-descriptions-item>
            <a-descriptions-item label="SQLite">
              <a-tag color="green">内置</a-tag>
            </a-descriptions-item>
          </a-descriptions>
        </a-card>
        <a-card title="当前配置" style="margin-top: 16px;">
          <a-descriptions :column="1" bordered size="small">
            <a-descriptions-item label="Vault 路径">{{ config?.vaultPath }}</a-descriptions-item>
            <a-descriptions-item label="Vault 名称">{{ config?.vaultName }}</a-descriptions-item>
            <a-descriptions-item label="Embedding 模型">{{ config?.embedding?.model }}</a-descriptions-item>
            <a-descriptions-item label="Agent 模型">{{ config?.agent?.model }}</a-descriptions-item>
          </a-descriptions>
        </a-card>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, onMounted } from 'vue';
import { api } from '../api/index.js';
import SetupView from './SetupView.vue';

const loading = ref(true);
const hasConfig = ref(false);
const config = ref(null);
const envStatus = ref({});

onMounted(async () => {
  try {
    config.value = await api.getConfig();
    hasConfig.value = !!config.value;
  } catch {
    hasConfig.value = false;
  }
  try {
    envStatus.value = await api.getEnvStatus();
  } catch {}
  loading.value = false;
});

async function onSetupDone() {
  config.value = await api.getConfig();
  hasConfig.value = true;
  envStatus.value = await api.getEnvStatus();
}
</script>

<style scoped>
.config-view { height: 100vh; overflow-y: auto; background: #f5f5f5; }
.loading { display: flex; justify-content: center; align-items: center; height: 100vh; }
.panel-header { display: flex; justify-content: space-between; align-items: center; padding: 16px 24px; background: #fff; border-bottom: 1px solid #e8e8e8; }
.panel-header h1 { font-size: 18px; font-weight: 600; margin: 0; }
.nav-links { display: flex; gap: 16px; }
.nav-link { color: #165dff; text-decoration: none; }
.panel-body { padding: 24px; }
.status-card { margin-bottom: 0; }
</style>
