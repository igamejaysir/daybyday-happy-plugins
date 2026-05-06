<template>
  <div class="record-item" :class="{ selected }">
    <div class="record-header">
      <a-checkbox :model-value="selected" @change="$emit('toggle', record.id)" />
      <a-tag
        :color="fieldTypeColor"
        size="small"
      >
        {{ meta.field_type === 'fact' ? 'Fact' : 'Summary' }}
      </a-tag>
      <span v-if="meta.fact_index != null" class="record-index">#{{ meta.fact_index }}</span>
      <span class="record-id" :title="record.id">{{ record.id }}</span>
    </div>
    <div class="record-document">
      {{ truncatedDocument }}
    </div>
  </div>
</template>

<script setup>
import { computed } from 'vue';

const props = defineProps({
  record: {
    type: Object,
    required: true,
  },
  selected: {
    type: Boolean,
    default: false,
  },
});

defineEmits(['toggle']);

const meta = computed(() => props.record.metadata || {});

const fieldTypeColor = computed(() => {
  if (meta.value.field_type === 'fact') return 'arcoblue';
  if (meta.value.field_type === 'summary') return 'green';
  return 'gray';
});

const shortId = computed(() => {
  const id = props.record.id || '';
  return id.length > 8 ? `${id.slice(0, 8)}…` : id;
});

const truncatedDocument = computed(() => {
  const doc = props.record.document || '';
  return doc.length > 200 ? `${doc.slice(0, 200)}…` : doc;
});
</script>

<style scoped>
.record-item {
  padding: 12px;
  border: 1px solid #e8e8e8;
  border-radius: 4px;
  margin-bottom: 8px;
  background: #fafafa;
  transition: background 0.15s;
}

.record-item:hover {
  background: #f0f0f0;
}

.record-item.selected {
  background: #e8f3ff;
  border-color: #bedaff;
}

.record-header {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
}

.record-index {
  font-size: 12px;
  color: #999;
}

.record-id {
  font-size: 11px;
  color: #bbb;
  font-family: 'SF Mono', 'Fira Code', monospace;
  margin-left: auto;
  margin-right: 4px;
}

.record-document {
  font-size: 13px;
  color: #555;
  line-height: 1.5;
  word-break: break-word;
}
</style>
