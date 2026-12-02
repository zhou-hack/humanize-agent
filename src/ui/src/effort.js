export const EFFORT_LEVELS = [
  { id: 'low', label: '低', desc: '快速直接，适合简单问答和小改动。' },
  { id: 'medium', label: '中', desc: '速度与质量平衡，适合常规任务。' },
  { id: 'high', label: '高', desc: '默认档位，适合大多数编码任务。', def: true },
  { id: 'xhigh', label: '极高', desc: '更深入的分析，适合复杂缺陷。' },
  { id: 'max', label: 'Max', desc: '最大推理预算，较慢、耗 token 多。' },
  { id: 'ultra', label: 'Ultra', desc: '当前与 Max 使用同一档位请求。' }
]

export function effortLabel(id) {
  return EFFORT_LEVELS.find(level => level.id === id)?.label ?? ''
}
