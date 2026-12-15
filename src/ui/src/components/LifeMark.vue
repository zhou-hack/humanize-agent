<script setup>
defineProps({ mode: String })
</script>

<template>
  <svg class="life-mark" viewBox="0 0 48 48" aria-hidden="true" fill="none" stroke-linecap="round" stroke-linejoin="round">
    <rect width="48" height="48" :fill="mode === 'future' ? 'var(--pine)' : 'var(--paper-path)'" />
    <g v-if="mode === 'future'" fill="var(--paper-path)">
      <path d="M31 5a9 9 0 1 0 10 13A11 11 0 0 1 31 5Z"/>
      <path d="m16 8 1.3 4 4 1.3-4 1.3-1.3 4-1.3-4-4-1.3 4-1.3Z"/>
      <circle cx="24" cy="6" r="1.1"/><circle cx="6" cy="19" r="1"/>
    </g>
    <g v-else-if="mode === 'roundtable'">
      <circle cx="24" cy="13" r="5" fill="var(--accent-fill)"/>
      <path d="M15 26a9 9 0 0 1 18 0" fill="var(--accent-fill)"/>
      <circle cx="9" cy="20" r="5.5" fill="var(--sage)"/>
      <circle cx="39" cy="20" r="5.5" fill="var(--pine)"/>
      <path d="M-1 40V36a10 9 0 0 1 20 0v7" fill="var(--sage)"/>
      <path d="M29 43v-7a10 9 0 0 1 20 0v4" fill="var(--pine)"/>
      <ellipse cx="24" cy="40" rx="16" ry="9" fill="var(--sun)" stroke="var(--paper-path)" stroke-width="2"/>
    </g>
    <g v-else>
      <circle cx="29" cy="16" r="9" fill="var(--sun)" />
      <path d="m9 12 3 2.5 4-4M5 17l2 2 3-2" stroke="var(--pine)" stroke-width="1.6"/>
    </g>
    <g v-if="mode !== 'roundtable'">
      <path d="M0 33 15 17l10 9 13-7 12 9v22H0Z" fill="var(--ridge)" />
      <path d="m8 25 7-8 6 6-6-2-3 4 1-4Z" fill="var(--paper-path)"/>
      <path d="M0 28Q9 24 24 30Q35 34 50 26V49H0Z" fill="var(--meadow)"/>
      <path d="M0 40Q36 27 50 31v18H0Z" fill="var(--sage)"/>
      <path d="M0 32Q19 32 50 44v6H0" fill="var(--pine)"/>
      <path d="M16 49C39 40 10 39 30 30C18 39 46 39 27 49" fill="var(--paper-path)"/>
      <g v-if="mode === 'branch'">
        <path d="M23 40Q22 34 7 30Q19 31 28 39" fill="var(--paper-path)"/>
        <path d="M22 34V10" stroke="var(--pine)" stroke-width="2.5"/>
        <path d="M18 12H33L37 15L33 18H18Z" fill="var(--accent-fill)"/>
        <path d="M26 20H12L8 23L12 26H26Z" fill="var(--pine)"/>
      </g>
      <path v-else d="M2 38 8 24l-2 1 4-10 4 10-2-1 6 14Zm30-2 5-10-2 1 4-10 4 10-2-1 5 11Z" fill="var(--pine)"/>
    </g>
  </svg>
</template>
