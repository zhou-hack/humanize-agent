<template>
  <svg class="trail-scene" viewBox="0 0 360 150" aria-hidden="true" fill="none">
    <defs>
      <pattern id="trail-hatch" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(24)">
        <path d="M0 0v5" stroke="var(--bg)" stroke-width="1.2" />
      </pattern>
      <g id="trail-pine">
        <path d="M0 0v-52" stroke="var(--pine)" stroke-width="2"/>
        <path d="M0-65Q-6-58-8-44l3-2-6 16 5-3-7 16 7-3-9 13Q1-1 14-8L7-20l6 3-8-17 6 4-7-16 4 2Q6-57 0-65" fill="var(--pine)"/>
        <path d="M0-54v45m0-17-6-6m6 15 7-8" stroke="var(--bg)" opacity=".4"/>
      </g>
    </defs>
    <circle cx="224" cy="59" r="37" fill="var(--sun)" />
    <path d="M143 46h59m-42-5h31m46-6h52m-25-5h15" stroke="var(--bg)" stroke-width="2"/>
    <path d="M63 115q35-11 56-30l33-26 13 9 12-6 37 24 15-4 33 11 29 26Z" fill="var(--ridge)"/>
    <path d="m119 85 33-26-6 13-6 2-4 8 15-7-17 16Zm39-7 19-16 14 10-15-5-4 8-2-4Z" fill="var(--bg)" opacity=".85"/>
    <path d="M89 118c65-10 87-42 130-41 30 0 57 32 97 36l-3 21Z" fill="var(--meadow)"/>
    <path d="M149 115c60-2 87-19 124-37l25 9 14-3 28 26-11 18Z" fill="var(--sage)"/>
    <path d="M149 115c60-2 87-19 124-37l25 9 14-3 28 26-11 18Z" fill="url(#trail-hatch)" opacity=".45"/>
    <path d="M9 131c66-6 95-36 147-32 53 5 98 26 165 25l31 15H9Z" fill="var(--meadow)"/>
    <path d="M43 139c73-14 105-34 161-20 57 15 70-8 111-14l39 34Z" fill="var(--sage)"/>
    <path d="M195 139c89-24-85-23-12-46 12-4 22-6 23-10 7 7-49 14-25 21 39 11 99 12 57 35Z" fill="var(--paper-path)"/>
    <use href="#trail-pine" transform="translate(93 119) scale(.48)" />
    <use href="#trail-pine" transform="translate(111 117) scale(.74)" />
    <use href="#trail-pine" transform="translate(294 118) scale(.78)" />
    <use href="#trail-pine" transform="translate(316 120) scale(1.25)" />
    <use href="#trail-pine" transform="translate(337 128) scale(.65)" />
    <path d="M0 140c53-6 126-29 173 0m90 0q45-31 97 0" fill="var(--pine)"/>
    <g stroke="var(--pine)" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
      <path d="M116 35q6-1 9 5 3-8 11-8m8-14q4 0 7 4 2-6 8-6m-59 39q4-2 7 2 0-4 6-6"/>
      <path d="M155 130V96" stroke-width="3"/>
      <path d="M148 99h22l6 4-6 4h-22Z" fill="var(--paper-path)"/>
    </g>
    <path d="M146 111h15v6h-15l-5-3Z" fill="var(--accent-fill)"/>
    <path d="M5 140h349" stroke="var(--pine)" stroke-width="1.5" stroke-linecap="round"/>
  </svg>
</template>
