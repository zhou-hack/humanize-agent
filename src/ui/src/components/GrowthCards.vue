<script setup>
import { computed, ref, watch } from 'vue'

const props = defineProps({ reviews: { type: Object, required: true } })
const emit = defineEmits(['source', 'draft', 'checkin'])
const period = ref('week')
const report = computed(() => props.reviews[period.value])
const revision = ref(0)
const unavailable = ref(false)
const url = computed(() => '/api/growth/card?period=' + period.value + '&v=' + revision.value)
watch(report, () => {
  unavailable.value = false
  revision.value++
})
const caption = computed(() => {
  const r = report.value
  return [
    r.title, r.from + ' 至 ' + r.to, r.days + ' 天共 ' + r.total + ' 条记录',
    r.series.filter(s => s.count !== null).map(s => s.label + ' ' + s.count + ' 条').join('、'),
    r.breakdown.map(s => s.label + ' ' + s.count + ' 条').join('、'),
    r.skills.map(s => s.name + ' ' + s.count + ' 条').join('、'),
    '本期完成 ' + r.completed + ' 个目标，进行中 ' + r.active + ' 个'
  ].filter(Boolean).join('。')
})
function discuss() {
  const { from, to, question } = report.value
  emit('draft', '请用 growth-review 复盘 ' + from + ' 至 ' + to + ' 的成长记录。结合这条跟进问题，给我一个有验收标准的下一步。\n' + question)
}
</script>

<template>
  <div class="report-bar">
    <div class="report-pick" role="group" aria-label="选择成长图卡">
      <button v-for="(item, key) in reviews" :key="key" :aria-pressed="key === period"
        @click="period = key">{{ item.title }}</button>
    </div>
    <a v-if="!unavailable" :href="url" :download="report.title + '-' + report.to + '.png'" class="link">保存图片 ↓</a>
  </div>
  <div class="report-view">
    <img v-if="!unavailable" :key="url" class="report-poster" :src="url" :alt="caption" @error="unavailable = true" />
    <div v-else class="growth-form"><h3>图卡暂不可用</h3><p>{{ caption }}</p></div>
    <section class="report-details" aria-live="polite">
      <p v-if="report.incomplete" role="status">有 {{ report.incomplete }} 条消息尚未整理成功，统计可能不完整。</p>
      <h3>{{ period === 'week' ? '本周足迹' : '学期足迹' }}</h3>
      <p v-if="!report.total">这段时间还没有记录。写下一件做过的事，下一次就能在这里看到。</p>
      <article v-for="row in report.highlights" :key="row.citation">
        <time>{{ row.date }}</time>
        <h4>{{ row.content }}</h4>
        <button v-if="row.conversationId" class="link" @click="emit('source', row.conversationId)">查看来源对话 ↗</button>
        <small v-else>建档填写</small>
      </article>
      <template v-if="report.goals.length">
        <h3>目标进度</h3>
        <div v-for="goal in report.goals" :key="goal.citation" class="growth-metric">
          <button v-if="goal.conversationId" class="link" @click="emit('source', goal.conversationId)">{{ goal.name }} ↗</button>
          <span v-else>{{ goal.name }}</span>
          <b>{{ goal.completed ? '已完成' : '进行中' }}</b>
        </div>
      </template>
      <section class="report-question">
        <h3>{{ report.needsUpdate ? '目标回访' : '下一步' }}</h3>
        <p>{{ report.question }}</p>
        <button v-if="report.followUp?.conversationId" class="link" @click="emit('source', report.followUp.conversationId)">回看目标原话 ↗</button>
        <div class="growth-row-actions">
          <button class="btn pri" @click="emit('checkin')">本周打卡</button>
          <button v-if="report.total || report.active" class="btn" @click="discuss">用 AI 复盘</button>
        </div>
      </section>
      <p>技能按相关记录条数统计。图中横杠表示日期未到。</p>
      <p>微信私聊发送 <code>/成长周报 开启</code> 可订阅周日报告。</p>
    </section>
  </div>
</template>
