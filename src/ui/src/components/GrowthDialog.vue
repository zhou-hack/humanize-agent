<script setup>
import { computed, onMounted, onUnmounted, ref } from 'vue'
import GrowthEditor from './GrowthEditor.vue'
import GrowthActions from './GrowthActions.vue'
import { getJson } from '../api'
import { sample, terms } from '../growthSample'

const emit = defineEmits(['close', 'source', 'draft'])
const dialog = ref(null)
const editing = ref(null)
function finishEdit() {
  editing.value = null
  refresh()
}
const demo = ref(false)
const term = ref(7)
const records = ref([])
const error = ref('')
const loading = ref(false)
const pending = ref(0)
const failed = ref(0)
let timer
let closed = false

async function refresh() {
  clearTimeout(timer)
  loading.value = true
  error.value = ''
  const rows = []
  try {
    let page
    do {
      page = await getJson('/api/growth?offset=' + rows.length)
      if (closed) return
      rows.push(...page.events)
    } while (page.has_more && page.events.length)
    records.value = [...new Map(rows.map(row => [row.id, row])).values()]
    pending.value = page.pending
    failed.value = page.failed
    if (pending.value) timer = setTimeout(() => {
      if (editing.value === null) refresh()
    }, 3000)
  } catch (e) {
    error.value = e.message
  } finally {
    loading.value = false
  }
}

onMounted(() => {
  dialog.value.showModal()
  refresh()
})
onUnmounted(() => { closed = true; clearTimeout(timer) })

const events = computed(() => demo.value ? sample.slice(0, term.value + 1).reverse() : records.value)
const goals = computed(() => {
  const latest = new Map()
  for (const row of events.value) {
    if (row.goal && !latest.has(row.goal)) latest.set(row.goal, row.goal_status)
  }
  return [...latest]
})
const skills = computed(() => {
  const counts = new Map()
  for (const row of events.value) {
    for (const { name, level } of row.skills) {
      const key = name.toLowerCase()
      if (!counts.has(key)) counts.set(key, { name, level, count: 0 })
      counts.get(key).count++
    }
  }
  return [...counts.values()].sort((a, b) => b.count - a.count)
})
const axes = computed(() => skills.value.slice(0, 6))
const scale = computed(() => Math.max(3, axes.value[0]?.count ?? 0))
function point(i, radius) {
  const a = 2 * Math.PI * i / axes.value.length
  return [150 + Math.sin(a) * radius, 118 - Math.cos(a) * radius]
}
function polygon(ratio) {
  return axes.value.map((item, i) => point(i, 80 * (ratio ?? item.count / scale.value)).join(',')).join(' ')
}
const kinds = { study:'学习', project:'项目', competition:'竞赛', internship:'实习', interest:'兴趣', goal:'目标', other:'经历' }
const states = { active:'进行中', completed:'已完成', paused:'已搁置' }
</script>

<template>
  <dialog ref="dialog" class="growth" aria-labelledby="growth-title" @close="emit('close')">
    <header>
      <h2 id="growth-title">成长档案</h2>
      <button class="ib" aria-label="关闭成长档案" @click="dialog.close()">✕</button>
    </header>
    <div class="growth-scroll">
      <div class="growth-actions">
        <button class="btn" :aria-pressed="!demo" @click="demo = false">我的记录</button>
        <button class="btn" :aria-pressed="demo" @click="demo = true" :disabled="editing !== null">四年示例</button>
        <button v-if="!demo" class="link" :disabled="loading || editing !== null" @click="refresh">{{ loading ? '读取中…' : '刷新' }}</button>
      </div>
      <section v-if="demo" class="growth-term">
        <strong>林遥 · {{ terms[term] }}</strong>
        <span>虚拟学生 · 截至 {{ sample[term].date }}</span>
        <input v-model.number="term" type="range" min="0" max="7" step="1" aria-label="查看学期" :aria-valuetext="terms[term]" />
        <div><span>大一</span><span>大二</span><span>大三</span><span>大四</span></div>
      </section>
      <template v-else>
        <GrowthActions v-if="editing === null" @draft="emit('draft', $event)" />
        <p role="alert" v-if="error">{{ error }}</p>
        <p role="status" v-if="pending">还有 {{ pending }} 条消息正在整理，完成后自动刷新。</p>
        <p v-if="failed">{{ failed }} 条消息抽取失败，档案可能不完整。</p>
      </template>
      <div v-if="events.length" class="growth-grid">
        <aside>
          <h3>技能证据</h3>
          <p>按相关经历计数，不代表熟练度。</p>
          <svg v-if="axes.length >= 3" viewBox="0 0 300 236" role="img" :aria-label="'证据最多的六项技能，外圈为 ' + scale + ' 条'">
            <polygon v-for="r in [1, 2/3, 1/3]" :key="r" :points="polygon(r)" />
            <g v-for="(s,i) in axes" :key="s.name">
              <line x1="150" y1="118" :x2="point(i,80)[0]" :y2="point(i,80)[1]" />
              <text :x="point(i,102)[0]" :y="point(i,102)[1]+4" text-anchor="middle">{{ s.name.length > 6 ? s.name.slice(0,5)+'…' : s.name }}</text>
            </g>
            <polygon class="growth-shape" :points="polygon()" />
          </svg>
          <div v-for="s in skills" :key="s.name" class="growth-metric">
            <span>{{ s.name }} · {{ s.level }}</span><b>{{ s.count }} 条</b>
          </div>
          <p v-if="!skills.length">暂无技能证据</p>
          <h3>目标进度</h3>
          <div class="growth-metric" v-for="[name, status] in goals" :key="name">
            <span>{{ name }}</span><b>{{ states[status] }}</b>
          </div>
          <p v-if="!goals.length">暂无明确目标</p>
        </aside>
        <section>
          <h3>成长时间线 · {{ events.length }}</h3>
          <article v-for="row in events" :key="row.id">
            <time>{{ row.date }} · {{ kinds[row.kind] }}</time>
            <h4>{{ row.content }}</h4>
            <blockquote>“{{ row.evidence }}”</blockquote>
            <div v-if="!demo" class="growth-row-actions">
              <button class="link" :disabled="editing !== null" @click="emit('source', row.conversation_id)">查看来源对话 ↗</button>
              <button class="link" :disabled="editing !== null" @click="editing = row.id">更正</button>
              <span v-if="row.version">已更正</span>
            </div>
            <GrowthEditor v-if="!demo && editing === row.id" :row="row" :kinds="kinds" :states="states"
              @cancel="finishEdit" @saved="finishEdit" />
          </article>
        </section>
      </div>
      <div v-else-if="!loading && !error && !pending" class="none">
        <h3>还没有成长记录</h3>
        聊聊最近做的项目、学到的技能，或打开四年示例看看。
      </div>
    </div>
  </dialog>
</template>
