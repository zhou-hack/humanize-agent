<script setup>
import { computed, nextTick, reactive, ref } from 'vue'
import { postJson } from '../api'
import EncoLogo from './EncoLogo.vue'

const emit = defineEmits(['saved', 'skip'])
const form = reactive({ study: '', interest: '', goal: '' })
const second = ref(false)
const busy = ref(false)
const error = ref('')
const heading = ref(null)
const filled = computed(() => Object.values(form).some(value => value.trim()))

async function step(next) {
  second.value = next
  await nextTick()
  heading.value.focus()
}

async function submit() {
  if (!second.value) return step(true)
  if (busy.value || !filled.value) return
  busy.value = true
  error.value = ''
  try {
    await postJson('/api/growth/initialize', form)
    emit('saved')
  } catch (e) {
    error.value = e.message
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <section class="growth-form growth-sheet growth-setup">
    <div class="setup-progress"><EncoLogo /><span>第 {{ second ? 2 : 1 }} 步 / 共 2 步</span></div>
    <h3 ref="heading" tabindex="-1">{{ second ? '最近想做成哪件事？' : '先认识一下你' }}</h3>
    <p>{{ second ? '方向还没定也没关系，写下想尝试的事就好。' : '三项中任选一项填写，之后可以在成长档案里更正。' }}</p>
    <form @submit.prevent="submit">
      <template v-if="!second">
        <label>年级和专业<input v-model="form.study" maxlength="240" placeholder="例如，大二，电子信息工程" /></label>
        <label>兴趣与实践<textarea v-model="form.interest" maxlength="240" rows="3" placeholder="例如，喜欢编程，做过一个课程小项目"></textarea></label>
      </template>
      <template v-else>
        <label>近期目标<textarea v-model="form.goal" maxlength="120" rows="3" placeholder="例如，这学期第一次参加校赛"></textarea></label>
        <p v-if="!filled">请填写目标，或返回上一步补充一项资料。</p>
        <p>保存时会在本机生成「我的成长起点」来源对话，不调用模型。</p>
      </template>
      <p v-if="error" role="alert">{{ error }}</p>
      <div class="growth-row-actions">
        <button v-if="second" type="button" class="btn" :disabled="busy" @click="step(false)">上一步</button>
        <button v-else type="button" class="link" @click="emit('skip')">暂时跳过</button>
        <button type="submit" class="btn pri" :disabled="busy || (second && !filled)">{{ second ? (busy ? '保存中…' : '建立成长档案') : '下一步' }}</button>
      </div>
    </form>
  </section>
</template>
