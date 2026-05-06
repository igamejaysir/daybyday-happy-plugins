<template>
  <div class="card-detail">
    <template v-if="!detail">
      <div class="empty-state">
        <div class="empty-icon">📋</div>
        <div class="empty-text">选择左侧卡片查看详情</div>
      </div>
    </template>

    <template v-else>
      <div class="detail-header">
        <div class="detail-header-row">
          <h2 class="detail-title">{{ detail.title || detail.vault_path }}</h2>
          <a-button type="primary" size="small" @click="showVaultDrawer = true">
            <template #icon><icon-eye /></template>
            查看源文件
          </a-button>
        </div>
        <div class="detail-meta">
          <a-tag size="small">{{ detail.type || 'markdown' }}</a-tag>
          <span class="meta-item">{{ records.length }} 条向量记录</span>
          <span v-if="detail.vault_mtime" class="meta-item meta-time">
            {{ detail.vault_mtime }}
          </span>
        </div>
      </div>

      <div class="detail-section records-section">
        <div class="section-title-row">
          <h3 class="section-title">向量记录</h3>
          <div v-if="records.length > 0" class="batch-actions">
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
              :disabled="selectedIds.size === 0"
              class="batch-delete-btn"
              @click="batchDeleteVisible = true"
            >
              {{ selectedIds.size > 0 ? `删除选中 (${selectedIds.size})` : '删除选中' }}
            </a-button>
          </div>
        </div>
        <div class="records-list">
          <RecordItem
            v-for="record in pagedRecords"
            :key="record.id"
            :record="record"
            :selected="selectedIds.has(record.id)"
            @toggle="onToggleRecord"
          />
          <div v-if="records.length === 0" class="empty-tip">暂无向量记录</div>
        </div>
        <div class="records-pagination">
          <a-pagination
            v-if="records.length > pageSize"
            :current="currentPage"
            :total="records.length"
            :page-size="pageSize"
            size="small"
            show-total
            @change="onPageChange"
          />
        </div>
      </div>
    </template>

    <a-drawer
      :visible="showVaultDrawer"
      :title="detail?.title || 'Vault 文件'"
      :width="'60%'"
      :footer="false"
      unmount-on-close
      @cancel="showVaultDrawer = false"
    >
      <div class="vault-markdown" v-html="renderedVault"></div>
    </a-drawer>

    <a-modal
      v-model:visible="batchDeleteVisible"
      title="确认批量删除"
      :ok-button-props="{ status: 'danger' }"
      @ok="onBatchDelete"
      @cancel="batchDeleteVisible = false"
    >
      <p>确定要删除选中的 {{ selectedIds.size }} 条向量记录吗？此操作不可恢复。</p>
    </a-modal>
  </div>
</template>

<script setup>
import { ref, computed, watch } from 'vue';
import { marked } from 'marked';
import { IconEye } from '@arco-design/web-vue/es/icon';
import RecordItem from './RecordItem.vue';

const props = defineProps({
  detail: {
    type: Object,
    default: null,
  },
});

const emit = defineEmits(['delete-records']);

const currentPage = ref(1);
const pageSize = 6;
const showVaultDrawer = ref(false);
const batchDeleteVisible = ref(false);

const records = computed(() => props.detail?.records || []);

const pagedRecords = computed(() => {
  const start = (currentPage.value - 1) * pageSize;
  return records.value.slice(start, start + pageSize);
});

const renderedVault = computed(() => {
  const d = props.detail;
  if (!d || !d.raw) return '';
  // 把 frontmatter 包裹成 yaml 代码块，其余内容保持原样
  const src = d.raw;
  let md;
  if (src.startsWith('---')) {
    const end = src.indexOf('---', 3);
    if (end !== -1) {
      const yaml = src.slice(3, end).trim();
      const rest = src.slice(end + 3).trim();
      md = '```yaml\n' + yaml + '\n```\n\n' + rest;
    } else {
      md = src;
    }
  } else {
    md = src;
  }
  return marked(md);
});

watch(
  () => props.detail?.vault_path,
  () => {
    currentPage.value = 1;
    showVaultDrawer.value = false;
    selectedIds.value.clear();
  }
);

const selectedIds = ref(new Set());

const isAllSelected = computed(() => {
  return records.value.length > 0 && selectedIds.value.size === records.value.length;
});

const isPartialSelected = computed(() => {
  return selectedIds.value.size > 0 && selectedIds.value.size < records.value.length;
});

function onToggleRecord(id) {
  const next = new Set(selectedIds.value);
  if (next.has(id)) {
    next.delete(id);
  } else {
    next.add(id);
  }
  selectedIds.value = next;
}

function onToggleAll() {
  if (isAllSelected.value) {
    selectedIds.value = new Set();
  } else {
    selectedIds.value = new Set(records.value.map(r => r.id));
  }
}

function onBatchDelete() {
  const ids = [...selectedIds.value];
  if (ids.length === 0) return;
  emit('delete-records', ids);
  selectedIds.value = new Set();
}

function onPageChange(page) {
  currentPage.value = page;
}
</script>

<style scoped>
.card-detail {
  display: flex;
  flex-direction: column;
  height: 100%;
  padding: 24px;
  overflow: hidden;
}

.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  height: 100%;
  color: #ccc;
}

.empty-icon {
  font-size: 48px;
  margin-bottom: 12px;
}

.empty-text {
  font-size: 15px;
}

.detail-header {
  flex-shrink: 0;
  margin-bottom: 24px;
}

.detail-header-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  margin-bottom: 8px;
}

.detail-title {
  font-size: 20px;
  font-weight: 600;
  color: #1a1a1a;
  flex: 1;
  min-width: 0;
}

.detail-meta {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.meta-item {
  font-size: 13px;
  color: #888;
}

.meta-time {
  font-family: 'SF Mono', 'Fira Code', monospace;
  font-size: 12px;
}

.records-section {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
}

.section-title {
  font-size: 14px;
  font-weight: 600;
  color: #555;
  margin-bottom: 0;
  padding-bottom: 0;
  flex-shrink: 0;
}

.section-title-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
  padding-bottom: 6px;
  border-bottom: 1px solid #f0f0f0;
}

.batch-actions {
  display: flex;
  align-items: center;
  gap: 12px;
}

.batch-delete-btn {
  min-width: 104px;
}

.records-list {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
}

.records-pagination {
  flex-shrink: 0;
  padding-top: 12px;
  text-align: center;
  border-top: 1px solid #f0f0f0;
  min-height: 36px;
}

.empty-tip {
  text-align: center;
  color: #bbb;
  padding: 24px 0;
  font-size: 13px;
}

/* Vault 抽屉 Markdown 样式 */
.vault-markdown {
  font-size: 14px;
  color: #333;
  line-height: 1.7;
}

.vault-markdown :deep(h1) {
  font-size: 22px;
  font-weight: 700;
  margin: 24px 0 12px;
  padding-bottom: 8px;
  border-bottom: 1px solid #eee;
}

.vault-markdown :deep(h2) {
  font-size: 18px;
  font-weight: 600;
  margin: 20px 0 10px;
  padding-bottom: 6px;
  border-bottom: 1px solid #f0f0f0;
}

.vault-markdown :deep(h3) {
  font-size: 16px;
  font-weight: 600;
  margin: 16px 0 8px;
}

.vault-markdown :deep(p) {
  margin: 8px 0;
}

.vault-markdown :deep(ul),
.vault-markdown :deep(ol) {
  padding-left: 24px;
  margin: 8px 0;
}

.vault-markdown :deep(li) {
  margin: 4px 0;
  line-height: 1.6;
}

.vault-markdown :deep(strong) {
  font-weight: 600;
  color: #1a1a1a;
}

.vault-markdown :deep(em) {
  font-style: italic;
}

.vault-markdown :deep(code) {
  background: #f4f4f5;
  padding: 2px 6px;
  border-radius: 4px;
  font-size: 13px;
  font-family: 'SF Mono', 'Menlo', monospace;
  color: #c7254e;
}

.vault-markdown :deep(pre) {
  background: #f6f8fa;
  border-radius: 6px;
  padding: 16px;
  overflow-x: auto;
  margin: 12px 0;
}

.vault-markdown :deep(pre code) {
  background: none;
  padding: 0;
  color: #333;
}

.vault-markdown :deep(blockquote) {
  border-left: 4px solid #ddd;
  padding: 8px 16px;
  margin: 12px 0;
  color: #666;
  background: #fafafa;
}

.vault-markdown :deep(hr) {
  border: none;
  border-top: 1px solid #e8e8e8;
  margin: 16px 0;
}

.vault-markdown :deep(a) {
  color: #165dff;
  text-decoration: none;
}

.vault-markdown :deep(table) {
  border-collapse: collapse;
  width: 100%;
  margin: 12px 0;
}

.vault-markdown :deep(th),
.vault-markdown :deep(td) {
  border: 1px solid #e8e8e8;
  padding: 8px 12px;
  text-align: left;
}

.vault-markdown :deep(th) {
  background: #fafafa;
  font-weight: 600;
}
</style>
