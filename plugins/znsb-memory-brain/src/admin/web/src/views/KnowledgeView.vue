<template>
  <div class="knowledge-view">
    <header class="view-header">
      <h1 class="view-title">记忆大脑 · 知识管理</h1>
    </header>

    <main class="view-body">
      <a-split
        :default-size="0.32"
        :min="0.2"
        :max="0.5"
        class="main-split"
      >
        <template #first>
          <CardList
            :cards="cards"
            :selected-path="selectedPath"
            :syncing="syncing"
            @select="onSelect"
            @resync="onResync"
            @delete-cards="onDeleteCards"
            @sync-all="onSyncAll"
          />
        </template>
        <template #second>
          <CardDetail
            :detail="selectedDetail"
            @delete-records="onDeleteRecords"
          />
        </template>
      </a-split>
    </main>

    <transition name="footer-slide">
      <footer v-if="syncing || syncDone" class="view-footer">
        <a-progress
          :percent="syncPercent"
          :status="syncDone ? 'success' : 'normal'"
          size="large"
          animation
        />
        <span class="sync-label">{{ syncMessage }}</span>
      </footer>
    </transition>
  </div>
</template>

<script setup>
import { ref, computed, onMounted, onUnmounted } from 'vue';
import { api } from '../api/index.js';
import CardList from '../components/CardList.vue';
import CardDetail from '../components/CardDetail.vue';

const cards = ref([]);
const selectedPath = ref('');
const selectedDetail = ref(null);

const syncing = ref(false);
const syncDone = ref(false);
const syncTotal = ref(0);
const syncProcessed = ref(0);
const syncMessage = ref('');

let eventSource = null;

const syncPercent = computed(() => {
  if (syncTotal.value === 0) return 0;
  return Math.min(1, syncProcessed.value / syncTotal.value);
});

onMounted(async () => {
  await loadCards();
  connectSSE();
});

onUnmounted(() => {
  disconnectSSE();
});

async function loadCards() {
  try {
    const data = await api.getCards();
    cards.value = data || [];
  } catch (e) {
    console.error('Failed to load cards:', e);
  }
}

async function onSelect(path) {
  selectedPath.value = path;
  try {
    const data = await api.getCardDetail(path);
    selectedDetail.value = data;
  } catch (e) {
    console.error('Failed to load card detail:', e);
    selectedDetail.value = null;
  }
}

async function onResync(path) {
  if (syncing.value) return;
  syncing.value = true;
  syncDone.value = false;
  syncTotal.value = 0;
  syncProcessed.value = 0;
  syncMessage.value = '启动中...';
  try {
    await api.syncCard(path);
  } catch (e) {
    console.error('Failed to resync card:', e);
    syncing.value = false;
  }
}

async function onDeleteCards(paths) {
  try {
    await Promise.all(paths.map(p => api.deleteCardRecords(p)));
    if (paths.includes(selectedPath.value)) {
      selectedDetail.value = null;
      selectedPath.value = '';
    }
    await loadCards();
  } catch (e) {
    console.error('Failed to batch delete cards:', e);
  }
}

async function onDeleteRecords(ids) {
  try {
    await api.deleteRecords(ids);
    if (selectedPath.value) {
      await onSelect(selectedPath.value);
    }
    await loadCards();
  } catch (e) {
    console.error('Failed to batch delete records:', e);
  }
}

async function onSyncAll() {
  if (syncing.value) return;
  syncing.value = true;
  syncDone.value = false;
  syncTotal.value = 0;
  syncProcessed.value = 0;
  syncMessage.value = '启动中...';
  try {
    await api.syncAll();
  } catch (e) {
    console.error('Failed to sync all:', e);
    syncing.value = false;
  }
}

function connectSSE() {
  eventSource = new EventSource('/api/sync/events');
  eventSource.onmessage = (event) => {
    try {
      const status = JSON.parse(event.data);
      syncTotal.value = status.total || 0;
      syncProcessed.value = status.processed || 0;
      syncMessage.value = status.message || '';

      if (status.running) {
        syncing.value = true;
        syncDone.value = false;
      } else if (syncing.value) {
        syncing.value = false;
        syncDone.value = true;
        if (syncTotal.value === 0) {
          syncTotal.value = 1;
          syncProcessed.value = 1;
        }
        syncMessage.value = status.message || '同步完成';
        loadCards();
        if (selectedPath.value) {
          onSelect(selectedPath.value);
        }
        setTimeout(() => {
          syncDone.value = false;
          syncMessage.value = '';
        }, 3000);
      }
    } catch {
      // ignore parse errors
    }
  };
  eventSource.onerror = () => {
    // SSE 断开后浏览器会自动重连
  };
}

function disconnectSSE() {
  if (eventSource) {
    eventSource.close();
    eventSource = null;
  }
}
</script>

<style scoped>
.knowledge-view {
  display: flex;
  flex-direction: column;
  height: 100vh;
  overflow: hidden;
  position: relative;
}

.view-header {
  padding: 12px 24px;
  border-bottom: 1px solid #e8e8e8;
  background: #fff;
  flex-shrink: 0;
}

.view-title {
  font-size: 18px;
  font-weight: 600;
  color: #1a1a1a;
}

.view-body {
  flex: 1;
  overflow: hidden;
}

.main-split {
  height: 100%;
}

.view-footer {
  position: absolute;
  bottom: 0;
  left: 0;
  right: 0;
  padding: 10px 24px;
  border-top: 1px solid #e8e8e8;
  background: rgba(250, 250, 250, 0.95);
  backdrop-filter: blur(4px);
  display: flex;
  align-items: center;
  gap: 16px;
  z-index: 100;
}

.view-footer .arco-progress {
  flex: 1;
}

.sync-label {
  font-size: 13px;
  color: #888;
  white-space: nowrap;
  flex-shrink: 0;
}

.footer-slide-enter-active,
.footer-slide-leave-active {
  transition: transform 0.3s ease, opacity 0.3s ease;
}

.footer-slide-enter-from,
.footer-slide-leave-to {
  transform: translateY(100%);
  opacity: 0;
}
</style>
