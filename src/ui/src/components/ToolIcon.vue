<script setup>
import { computed } from 'vue'
import { iconSvg } from '../toolIcons'

const props = defineProps({ name: { type: String, default: '' } })
const svg = computed(() => iconSvg(props.name))
</script>

<template>
  <span class="ticon" v-html="svg"></span>
</template>
