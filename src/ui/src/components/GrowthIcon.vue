<script setup>
defineProps({ name: String })
const paths = {
  review: 'M5 4h13a2 2 0 0 1 2 2v14H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2M8 2v4m8-4v4M4 9h16M8 14l3 3 5-5',
  resume: 'M14 3H5v18h14V8l-5-5v5h5M9 12h6m-6 4h4',
  interview: 'M9 6a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0ZM5 11a7 7 0 0 0 14 0m-7 7v3m-4 0h8',
  paths: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm5 5-3 7-7 3 3-7Z',
  year: 'M4 19V9m5 10V5m6 14v-7m5 7V3',
  material: 'M12 15V3m-5 5 5-5 5 5M4 14v5a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5'
}
</script>

<template>
  <svg class="growth-icon" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path :d="paths[name]" />
  </svg>
</template>
