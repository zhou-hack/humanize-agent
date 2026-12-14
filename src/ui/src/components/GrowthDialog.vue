<script setup>
import { computed, onMounted, onUnmounted, ref } from 'vue'
import GrowthEditor from './GrowthEditor.vue'
import GrowthActions from './GrowthActions.vue'
import GrowthSetup from './GrowthSetup.vue'
import GrowthCards from './GrowthCards.vue'
import { getJson } from '../api'
import { kinds, states, periodsFor, summarize, reportText } from '../growthReport'
import comparison from '../growthAnswers.json'
import { sample, terms } from '../growthSample'

const emit = defineEmits(['close', 'source', 'draft'])
const props = defineProps({ section: String })
const dialog = ref(null)
const editing = ref(null)
function finishEdit() {
  editing.value = null
  refresh()
}
const page = ref(props.section || 'records')
const pages = { records: '我的记录', cards: '成长图卡', checkin: '本周打卡', material: '导入材料', demo: '四年示例' }
const reviews = ref(null)
const demo = computed(() => page.value === 'demo')
function switchPage(key) {
  if (editing.value !== null) return
  page.value = key
  dialog.value.querySelector('.growth-scroll').scrollTop = 0
}
const term = ref(7)
const records = ref([])
const error = ref('')
const loading = ref(false)
const pending = ref(0)
const failed = ref(0)
const empty = computed(() => !records.value.length && !pending.value && !error.value && !loading.value)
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
      page = await getJson('/api/growth?offset=' + rows.length + (rows.length ? '' : '&reviews=1'))
      if (closed) return
      if (!rows.length) reviews.value = page.reviews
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

const mode = ref('all')
const start = ref('')
const filter = ref('')
const periods = computed(() => periodsFor(records.value, mode.value))
const period = computed(() => periods.value.find(p => p.from === start.value) ?? periods.value[0])
const events = computed(() => {
  if (demo.value) return sample.slice(0, term.value + 1).reverse()
  const { from, to } = period.value
  return records.value.filter(row => (!from || (row.date >= from && row.date <= to))
    && (!filter.value || row.kind === filter.value))
})
const profile = computed(() => summarize(events.value))
const skills = computed(() => profile.value.skills)
const goals = computed(() => profile.value.goals)
const title = computed(() => demo.value ? '虚拟示例 · 截至' + terms[term.value]
  : period.value.label + (filter.value ? ' · ' + kinds[filter.value] : ''))
function download() {
  const file = new Blob([reportText(title.value, events.value)], { type: 'text/plain;charset=utf-8' })
  const link = document.createElement('a')
  link.href = URL.createObjectURL(file)
  link.download = '成长档案-' + title.value + '.txt'
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}
function review() {
  const { from, to } = period.value
  const range = from ? from + ' 至 ' + to : '全部时间'
  const kind = filter.value ? '，限定 kind=' + filter.value : ''
  emit('draft', '请用 growth-review 复盘我的成长账本，范围为' + range + kind + '。按日期引用原话，说明进步、偏离目标之处和下一步。')
}
const axes = computed(() => skills.value.slice(0, 6))
const scale = computed(() => Math.max(3, axes.value[0]?.count ?? 0))
function point(i, radius) {
  const a = 2 * Math.PI * i / axes.value.length
  return [150 + Math.sin(a) * radius, 118 - Math.cos(a) * radius]
}
function polygon(ratio) {
  return axes.value.map((item, i) => point(i, 80 * (ratio ?? item.count / scale.value)).join(',')).join(' ')
}
</script>

<template>
  <dialog ref="dialog" class="growth" :class="{ onboarding: empty && page === 'records' }" aria-labelledby="growth-title" @close="emit('close')">
    <header>
      <h2 id="growth-title" class="grow">成长档案</h2>
      <button v-if="page === 'cards' || (page === 'records' && !empty)" class="link" :disabled="loading || editing !== null" @click="refresh">{{ loading ? '读取中…' : '刷新记录' }}</button>
      <button class="ib" aria-label="关闭成长档案" @click="dialog.close()">✕</button>
    </header>
    <nav class="growth-pages" aria-label="档案视图">
      <button v-for="(label, key) in pages" :key="key" :aria-pressed="page === key"
        :disabled="editing !== null" @click="switchPage(key)">{{ label }}</button>
    </nav>
    <div v-page-motion="page" class="growth-scroll">
      <GrowthActions :section="page" :show-tools="editing === null && records.length > 0" @draft="emit('draft', $event)" />
      <GrowthSetup v-if="empty"
        v-show="page === 'records'" @saved="refresh" @skip="emit('close')" />
      <template v-if="page === 'cards'">
        <p v-if="error" role="alert">{{ error }}</p>
        <GrowthCards v-else-if="reviews" :reviews="reviews" @source="emit('source', $event)" @draft="emit('draft', $event)" @checkin="switchPage('checkin')" />
        <p v-else role="status">{{ loading ? '正在整理成长图卡…' : '暂时无法读取图卡，请刷新记录。' }}</p>
      </template>
      <template v-if="demo || page === 'records'">
        <section v-if="demo" class="growth-term">
          <strong>林遥 · {{ terms[term] }}</strong>
          <span>虚拟学生 · 截至 {{ sample[term].date }}</span>
          <input v-model.number="term" type="range" min="0" max="7" step="1" aria-label="查看学期" :aria-valuetext="terms[term]" />
          <div><span>大一</span><span>大二</span><span>大三</span><span>大四</span></div>
          <h3>{{ comparison.question }}</h3>
          <section class="growth-compare">
            <section>
              <b>没有档案</b>
              <p>{{ comparison.baseline }}</p>
            </section>
            <section aria-live="polite">
              <b>截至{{ terms[term] }} · {{ term + 1 }} 条经历</b>
              <p>{{ comparison.answers[term] }}</p>
            </section>
          </section>
          <small>模型预生成，经校订 · {{ comparison.model }}</small>
        </section>
        <template v-else>
          <p role="alert" v-if="error">{{ error }}</p>
          <p role="status" v-if="pending">还有 {{ pending }} 条消息正在整理</p>
          <p v-if="failed">{{ failed }} 条消息抽取失败，档案可能不完整。</p>
        </template>
        <fieldset v-if="!demo && records.length" class="growth-filter" :disabled="editing !== null">
          <select aria-label="汇总周期" v-model="mode" @change="start = ''">
            <option value="all">全部时间</option><option value="week">按周</option>
            <option value="term">按学期</option><option value="year">按年</option>
          </select>
          <select v-if="mode !== 'all'" aria-label="选择时段" :value="period.from" @change="start = $event.target.value">
            <option v-for="p in periods" :key="p.from" :value="p.from">{{ p.label }}</option>
          </select>
          <select aria-label="经历类型" v-model="filter">
            <option value="">全部类型</option>
            <option v-for="(label, key) in kinds" :key="key" :value="key">{{ label }}</option>
          </select>
        </fieldset>
        <div v-if="events.length" class="growth-summary">
          <span>{{ profile.summary }}</span>
          <div class="growth-row-actions" v-if="editing === null">
            <button v-if="!demo" class="link" @click="review">用 AI 复盘</button>
            <button class="link" @click="download">导出文本</button>
          </div>
        </div>
        <div v-if="events.length" class="growth-grid">
          <aside>
            <h3>技能证据</h3>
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
                <span v-if="row.initial">建档填写</span>
                <button v-else class="link" :disabled="editing !== null" @click="emit('source', row.conversation_id)">查看来源对话 ↗</button>
                <button class="link" :disabled="editing !== null" @click="editing = row.id">更正</button>
                <span v-if="row.version">已更正</span>
              </div>
              <GrowthEditor v-if="!demo && editing === row.id" :row="row" :kinds="kinds" :states="states"
                @cancel="finishEdit" @saved="finishEdit" />
            </article>
          </section>
        </div>
        <div v-else-if="records.length" class="none">所选范围没有记录，请更换时段或类型。</div>
      </template>
    </div>
  </dialog>
</template>
