<script setup>
import { computed, ref } from 'vue'
import GrowthIcon from './GrowthIcon.vue'
import GrowthMaterial from './GrowthMaterial.vue'

defineProps({ section: String, showTools: Boolean })
const emit = defineEmits(['draft'])
const progress = ref('')
const obstacle = ref('')
const next = ref('')
const actions = [
  ['学期复盘', '请用 growth-review 复盘本学期，核对目标与行动，给我一项下周能验收的任务。'],
  ['写简历', '请用 growth-resume 根据成长档案写一份实习简历草稿，附上每项经历的证据。'],
  ['模拟面试', '请用 growth-interview 围绕我的实际项目模拟面试，每次只问一个问题。'],
  ['路径规划', '请用 growth-paths 比较就业、考研和保研，指出我还缺哪些证据。'],
  ['成长年报', '请用 growth-year 梳理今年的转折、成果、目标变化和明年第一步。']
]
const lines = computed(() => [
  ['本周完成', progress.value], ['遇到的困难', obstacle.value], ['下周目标', next.value]
].filter(([, value]) => value.trim()).map(([label, value]) => label + '：' + value.trim()))

function checkIn() {
  if (!lines.value.length) return
  emit('draft', ['本周打卡', ...lines.value, '请结合成长档案复盘，帮我确定下一步。'].join('\n'))
}
</script>

<template>
  <div v-if="section === 'records' && showTools" class="growth-actions growth-tools">
    <button v-for="[label, prompt] in actions" :key="label" class="btn" @click="emit('draft', prompt)">{{ label }}</button>
  </div>
  <section v-show="section === 'checkin'" class="growth-form growth-sheet">
    <h3><GrowthIcon name="review" />回顾这一周</h3>
    <p>任选一项填写，发送前还可以在对话框里修改。</p>
    <form @submit.prevent="checkIn">
      <label>完成了什么？<textarea v-model="progress" maxlength="800" rows="2" placeholder="例如，完成了课程项目的搜索功能"></textarea></label>
      <label>哪里卡住了？<textarea v-model="obstacle" maxlength="500" rows="2"></textarea></label>
      <label>下周想完成什么？<textarea v-model="next" maxlength="500" rows="2"></textarea></label>
      <button type="submit" class="btn pri" :disabled="!lines.length">填入对话框</button>
    </form>
  </section>
  <GrowthMaterial v-show="section === 'material'" @draft="emit('draft', $event)" />
</template>
