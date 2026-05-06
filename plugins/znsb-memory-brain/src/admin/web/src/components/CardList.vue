<template>
  <div class="card-list">
    <div class="card-list-header">
      <a-input-search
        v-model="searchText"
        placeholder="搜索卡片标题或摘要..."
        allow-clear
        class="card-search"
      />
      <a-button
        type="primary"
        size="small"
        :loading="syncing"
        @click="$emit('sync-all')"
      >
        增量同步
      </a-button>
    </div>

    <div v-if="cards.length > 0" class="card-list-toolbar">
      <a-checkbox
        :model-value="isAllSelected"
        :indeterminate="isPartialSelected"
        @change="onToggleAll"
      >
        全选
      </a-checkbox>
      <a-button
        type="primary"
        size="mini"
        status="danger"
        :disabled="selectedPaths.size === 0"
        class="batch-delete-btn"
        @click="batchDeleteVisible = true"
      >
        {{ selectedPaths.size > 0 ? `删除选中 (${selectedPaths.size})` : '删除选中' }}
      </a-button>
    </div>

    <div class="card-list-body">
      <div
        v-for="card in filteredCards"
        :key="card.vault_path"
        class="card-item"
        :class="{ active: card.vault_path === selectedPath, selected: selectedPaths.has(card.vault_path) }"
        @click="$emit('select', card.vault_path)"
      >
        <div class="card-item-check" @click.stop>
          <a-checkbox
            :model-value="selectedPaths.has(card.vault_path)"
            @change="onToggleCard(card.vault_path)"
          />
        </div>
        <div class="card-item-main">
          <div class="card-item-title">{{ card.title || card.vault_path }}</div>
          <div class="card-item-meta">
            <a-tag
              :color="statusColor(card.sync_status)"
              size="small"
            >
              {{ statusLabel(card.sync_status) }}
            </a-tag>
            <a-tag
              size="small"
              color="arcoblue"
              class="record-count-tag"
            >
              {{ Math.min(card.chroma_records ?? 0, 999) }}
            </a-tag>
          </div>
        </div>
        <div class="card-item-actions" @click.stop>
          <a-button
            type="outline"
            size="mini"
            :disabled="syncing"
            @click="$emit('resync', card.vault_path)"
          >
            <template #icon><icon-refresh /></template>
            重新同步
          </a-button>
        </div>
      </div>

      <div v-if="filteredCards.length === 0" class="empty-tip">
        {{ searchText ? '没有匹配的卡片' : '暂无卡片数据' }}
      </div>
    </div>

    <div class="card-list-footer">
      共 {{ cards.length }} 张卡片 · {{ totalRecords }} 条向量记录
    </div>

    <a-modal
      v-model:visible="batchDeleteVisible"
      title="确认批量删除"
      :ok-button-props="{ status: 'danger' }"
      @ok="onBatchDelete"
      @cancel="batchDeleteVisible = false"
    >
      <p>确定要删除选中的 {{ selectedPaths.size }} 张卡片吗？将同时删除 Vault 文件和 Chroma 向量记录，此操作不可恢复。</p>
    </a-modal>
  </div>
</template>

<script setup>
import { ref, computed } from 'vue';
import { IconRefresh } from '@arco-design/web-vue/es/icon';

const props = defineProps({
  cards: {
    type: Array,
    default: () => [],
  },
  selectedPath: {
    type: String,
    default: '',
  },
  syncing: {
    type: Boolean,
    default: false,
  },
});

const emit = defineEmits(['select', 'resync', 'delete-cards', 'sync-all']);

const searchText = ref('');
const batchDeleteVisible = ref(false);
const selectedPaths = ref(new Set());

const filteredCards = computed(() => {
  if (!searchText.value) return props.cards;
  const q = searchText.value.toLowerCase();
  return props.cards.filter(
    (card) =>
      (card.title || '').toLowerCase().includes(q) ||
      (card.summary || '').toLowerCase().includes(q)
  );
});

const totalRecords = computed(() =>
  props.cards.reduce((sum, card) => sum + (card.chroma_records ?? 0), 0)
);

const isAllSelected = computed(() => {
  return filteredCards.value.length > 0 && selectedPaths.value.size === filteredCards.value.length;
});

const isPartialSelected = computed(() => {
  return selectedPaths.value.size > 0 && selectedPaths.value.size < filteredCards.value.length;
});

function onToggleCard(vaultPath) {
  const next = new Set(selectedPaths.value);
  if (next.has(vaultPath)) {
    next.delete(vaultPath);
  } else {
    next.add(vaultPath);
  }
  selectedPaths.value = next;
}

function onToggleAll() {
  if (isAllSelected.value) {
    selectedPaths.value = new Set();
  } else {
    selectedPaths.value = new Set(filteredCards.value.map(c => c.vault_path));
  }
}

function onBatchDelete() {
  const paths = [...selectedPaths.value];
  if (paths.length === 0) return;
  emit('delete-cards', paths);
  selectedPaths.value = new Set();
  batchDeleteVisible.value = false;
}

function statusColor(status) {
  if (status === 'synced') return 'green';
  if (status === 'outdated') return 'orangered';
  return 'gray';
}

function statusLabel(status) {
  if (status === 'synced') return '已同步';
  if (status === 'outdated') return '已过时';
  return '未同步';
}
</script>

<style scoped>
.card-list {
  display: flex;
  flex-direction: column;
  height: 100%;
}

.card-list-header {
  display: flex;
  gap: 8px;
  padding: 12px;
  border-bottom: 1px solid #e8e8e8;
}

.card-search {
  flex: 1;
}

.card-list-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 12px 8px 21px;
  border-bottom: 1px solid #f0f0f0;
}

.batch-delete-btn {
  min-width: 104px;
}
.card-list-body {
  flex: 1;
  overflow-y: auto;
  padding: 8px 12px;
}

.card-item {
  display: flex;
  align-items: center;
  padding: 10px 8px 10px 4px;
  border-radius: 4px;
  cursor: pointer;
  transition: background 0.15s;
  margin-bottom: 4px;
}

.card-item:hover {
  background: #f5f5f5;
}

.card-item.active {
  background: #e8f3ff;
}

.card-item.selected {
  background: #f0f5ff;
}

.card-item-check {
  flex-shrink: 0;
  padding: 0 4px;
}

.card-item-main {
  flex: 1;
  min-width: 0;
}

.card-item-title {
  font-size: 14px;
  font-weight: 500;
  color: #333;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.card-item-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 4px;
}

.record-count-tag {
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.card-item-actions {
  display: none;
  flex-shrink: 0;
  margin-left: 8px;
}

.card-item:hover .card-item-actions {
  display: flex;
}

.card-list-footer {
  padding: 8px 12px;
  border-top: 1px solid #e8e8e8;
  font-size: 12px;
  color: #999;
  text-align: center;
}

.empty-tip {
  text-align: center;
  color: #bbb;
  padding: 32px 0;
  font-size: 13px;
}
</style>
