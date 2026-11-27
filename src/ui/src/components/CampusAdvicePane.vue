<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { createCampusAdvice, getCampusAdvice, likeCampusAdvice } from '../api'

const emit = defineEmits(['close'])
const items = ref([])
const sort = ref('latest')
const role = ref('senior_female')
const nickname = ref('')
const content = ref('')
const loading = ref(true)
const refreshing = ref(false)
const submitting = ref(false)
const error = ref('')
const notice = ref('')
let requestId = 0
let disposed = false
let timer

async function load(silent = false) {
  const currentRequest = ++requestId
  if (silent) refreshing.value = true
  else loading.value = !items.value.length
  error.value = ''
  try {
    const result = await getCampusAdvice(sort.value)
    if (!disposed && currentRequest === requestId) items.value = result.items
  } catch (err) {
    if (!disposed && currentRequest === requestId) error.value = `建议加载失败：${err.message}`
  } finally {
    if (!disposed && currentRequest === requestId) {
      loading.value = false
      refreshing.value = false
    }
  }
}

async function submit() {
  const text = content.value.trim()
  if (!text || submitting.value) return
  submitting.value = true
  error.value = ''
  notice.value = ''
  try {
    await createCampusAdvice({ role: role.value, nickname: nickname.value, content: text })
    content.value = ''
    notice.value = '建议已公开，enco 会在后续相关问答中参考。'
    await load(true)
  } catch (err) {
    error.value = `发布失败：${err.message}`
  } finally {
    if (!disposed) submitting.value = false
  }
}

function changeSort(next) {
  if (sort.value === next) return
  sort.value = next
  load(true)
}

async function toggleLike(item) {
  if (item.likeBusy) return
  const next = !item.liked
  // 作废正在进行的后台刷新，避免它的旧结果覆盖本次点赞
  requestId += 1
  refreshing.value = false
  item.likeBusy = true
  item.liked = next
  item.likeCount += next ? 1 : -1
  try {
    const result = await likeCampusAdvice(item.id, next)
    Object.assign(item, { likeCount: result.likeCount, liked: result.liked })
  } catch (err) {
    item.liked = !next
    item.likeCount += next ? -1 : 1
    error.value = `点赞失败：${err.message}`
  } finally {
    item.likeBusy = false
  }
}

function roleName(value) {
  return value === 'senior_female' ? '学姐' : '学长'
}

function formatTime(timestamp) {
  return new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false
  }).format(new Date(timestamp))
}

onMounted(() => {
  load()
  timer = window.setInterval(() => load(true), 15000)
})

onBeforeUnmount(() => {
  disposed = true
  requestId += 1
  window.clearInterval(timer)
})
</script>

<template>
  <section class="pane advice-pane">
    <header class="head">
      <span class="dot" aria-hidden="true"></span>
      <h1><span class="head-section">[04]</span>校园树洞 <em>Shared notes.</em></h1>
      <span class="head-meta">PUBLIC · SHARED</span>
      <button type="button" @click="emit('close')">返回对话</button>
    </header>

    <main class="advice-body">
      <section class="advice-intro">
        <div class="empty-kicker">(04) — EXPERIENCE PASSED FORWARD</div>
        <h2>把走过的弯路，<br>留给后来的人。</h2>
        <p>学姐学长留下的每一条经验，都会公开展示，并成为 enco 回答相关问题时的一份参考。</p>
      </section>

      <form class="advice-form" @submit.prevent="submit">
        <div class="advice-form-head">
          <div><span class="lbl">NEW NOTE</span><h3>留下一条建议</h3></div>
          <span class="advice-public-tag">公开发布</span>
        </div>
        <div class="advice-role" aria-label="选择身份">
          <button type="button" :class="{ active: role === 'senior_female' }" :aria-pressed="role === 'senior_female'" @click="role = 'senior_female'">学姐</button>
          <button type="button" :class="{ active: role === 'senior_male' }" :aria-pressed="role === 'senior_male'" @click="role = 'senior_male'">学长</button>
        </div>
        <label class="advice-field">
          <span>昵称 <small>选填，也可匿名</small></span>
          <input v-model="nickname" maxlength="20" placeholder="怎么称呼你" :disabled="submitting">
        </label>
        <label class="advice-field">
          <span>你的建议</span>
          <textarea v-model="content" maxlength="1000" rows="5" required placeholder="例如：选课前可以先问问上一届的课程体验；活动物资最好提前一周确认……" :disabled="submitting"></textarea>
        </label>
        <div class="advice-form-foot">
          <span>{{ content.length }} / 1000</span>
          <button class="primary" type="submit" :disabled="submitting || !content.trim()">{{ submitting ? '正在发布…' : '公开这条建议 ↗' }}</button>
        </div>
      </form>

      <p v-if="notice" class="advice-notice" aria-live="polite">{{ notice }}</p>
      <p v-if="error" class="advice-error" aria-live="polite">{{ error }}</p>

      <section class="advice-list">
        <div class="advice-list-head">
          <div><span class="lbl">SHARED NOTES</span><h3>大家留下的经验</h3></div>
          <div class="advice-list-tools">
            <div class="advice-sort" role="group" aria-label="排序方式">
              <button type="button" :class="{ active: sort === 'likes' }" :aria-pressed="sort === 'likes'" @click="changeSort('likes')">点赞量最高</button>
              <button type="button" :class="{ active: sort === 'latest' }" :aria-pressed="sort === 'latest'" @click="changeSort('latest')">最新发布</button>
            </div>
            <button type="button" :disabled="refreshing" @click="load(true)">{{ refreshing ? '刷新中…' : '刷新' }}</button>
          </div>
        </div>
        <div v-if="loading" class="advice-empty">正在拾起大家留下的经验…</div>
        <div v-else-if="!items.length" class="advice-empty">这里还没有建议，来留下第一条吧。</div>
        <article v-for="item in items" v-else :key="item.id" class="advice-note">
          <div class="advice-note-meta">
            <span class="advice-avatar">{{ roleName(item.role) }}</span>
            <div><strong>{{ item.nickname || `匿名${roleName(item.role)}` }}</strong><span>{{ roleName(item.role) }} · {{ formatTime(item.createdAt) }}</span></div>
            <span class="advice-note-id">#{{ String(item.id).padStart(3, '0') }}</span>
          </div>
          <p>{{ item.content }}</p>
          <button
            type="button"
            class="advice-like"
            :class="{ active: item.liked }"
            :aria-pressed="item.liked"
            :title="item.liked ? '取消点赞' : '点赞'"
            @click="toggleLike(item)">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 10v12"/><path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z"/></svg>
            <span>{{ item.likeCount }}</span>
          </button>
        </article>
      </section>
    </main>
  </section>
</template>
