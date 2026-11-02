import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateDashboardProgress } from '../src/service/dashboard-progress.mjs';

test('客户进度按披露项去重，统计正文、手工答案及有效表格', () => {
  const templates = ['1', '2', '3', '4'].map((id, index) => ({ id, pageIndex: index }));
  const result = calculateDashboardProgress({ templates,
    rows: [{ item_id: '1', content: '已填写' }, { item_id: '4', content: '【待补充】' }, { item_id: '99', content: '无关' }],
    inputs: [{ item_id: '1', answer: '补充' }, { item_id: '2', answer: '0' }],
    tables: [{ item_id: '3', table_data: { columns: ['metric', 'value'], rows: [{ metric: '用量', value: '0' }] } }],
  });
  assert.deepEqual(result, { filled: 3, total: 4, percent: 75 });
});
