<script setup>
import { reactive, ref } from 'vue'
import { reviseGrowth } from '../api'

const props = defineProps({ row: Object, kinds: Object, states: Object })
const emit = defineEmits(['cancel', 'saved'])
const busy = ref(false)
const error = ref('')
const removing = ref(false)
const form = reactive({
  date: props.row.date, kind: props.row.kind, content: props.row.content,
  skills: props.row.skills.map(skill => ({ ...skill })),
  name: props.row.goal ?? '', status: props.row.goal_status ?? 'active'
})

async function submit() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    const { date, kind, content, skills, name, status } = form
    await reviseGrowth(props.row, removing.value ? null : {
      date, kind, content, skills, goal: name.trim() ? { name, status } : undefined
    })
    emit('saved')
  } catch (e) {
    error.value = e.message
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="growth-form">
    <form @submit.prevent="submit">
      <template v-if="!removing">
        <label>日期<input type="date" required v-model="form.date" /></label>
        <label>类型<select v-model="form.kind">
          <option v-for="(label, key) in kinds" :key="key" :value="key">{{ label }}</option>
        </select></label>
        <label>经历<textarea v-model="form.content" required maxlength="300" rows="2"></textarea></label>
        <div class="growth-skill-edit" v-for="(skill, i) in form.skills" :key="i">
          <input aria-label="技能名称" placeholder="技能" maxlength="120" required v-model="skill.name" />
          <input aria-label="实践阶段" placeholder="实践阶段" maxlength="120" required v-model="skill.level" />
          <button type="button" class="link" @click="form.skills.splice(i, 1)">移除技能</button>
        </div>
        <button v-if="form.skills.length < 12" type="button" class="link" @click="form.skills.push({name:'',level:''})">＋ 添加技能</button>
        <label>关联目标<input v-model="form.name" maxlength="120" :required="form.kind === 'goal'" /></label>
        <label v-if="form.name.trim()">状态<select v-model="form.status">
          <option v-for="(label, key) in states" :key="key" :value="key">{{ label }}</option>
        </select></label>
      </template>
      <p v-else>确认移除这条记录及其关联的技能和目标？原始对话仍会保留。</p>
      <p v-if="error" role="alert">{{ error }}</p>
      <div class="growth-row-actions">
        <button class="btn pri" :disabled="busy">{{ removing ? '确认移除' : '保存更正' }}</button>
        <button type="button" class="btn" :disabled="busy" @click="removing ? removing = false : emit('cancel')">取消</button>
        <button v-if="!removing" type="button" class="link danger" :disabled="busy" @click="removing = true">移除记录</button>
      </div>
    </form>
  </div>
</template>
