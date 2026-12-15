<script setup>
import EncoLogo from './EncoLogo.vue'
import { nextTick, ref } from 'vue'
import ContextMenu from './ContextMenu.vue'

const props = defineProps({
  groups: { type: Array, required: true },
  activeId: { type: String, default: '' },
  running: Boolean,
  busy: Boolean,
  sort: { type: String, default: 'recent' },
  loading: Boolean,
  hasMore: Boolean,
  error: { type: String, default: '' },
  /** 是否已进入多 Agent 模式 */
  teamMode: Boolean,
  /** 会话是否具备团队能力（能按模型名取成员客户端） */
  teamAvailable: Boolean,
  modeBusy: Boolean
})
const emit = defineEmits([
  'new-chat', 'growth', 'phone-data', 'search', 'collapse', 'open', 'open-live', 'new-in',
  'rename', 'manage', 'sort', 'theme', 'more', 'retry', 'settings', 'team-mode'
])

const shut = ref(new Set(['__archive__']))
const renamingId = ref('')
const renameText = ref('')
const renameInput = ref(null)
const setRenameInput = (el) => { renameInput.value = el }
const menu = ref({ open: false, anchor: null, items: [], kind: '', target: null })

function toggleGroup(key) {
  const next = new Set(shut.value)
  next.has(key) ? next.delete(key) : next.add(key)
  shut.value = next
}

function openItemMenu(event, conversation) {
  event.stopPropagation()
  menu.value = {
    open: true,
    anchor: event.currentTarget,
    kind: 'item',
    target: conversation,
    items: [
      ...(conversation.status === 'closed'
        ? [{ key: 'restore', label: '取消归档' }, { key: 'rename', label: '重命名' }]
        : [{ key: 'archive', label: '归档' }]),
      { key: 'remove', label: '删除', danger: true, confirm: '确认删除对话及关联成长记录' }
    ]
  }
}

function openSortMenu(event) {
  event.stopPropagation()
  menu.value = {
    open: true,
    anchor: event.currentTarget,
    kind: 'sort',
    target: null,
    items: [
      { header: '排序' },
      { key: 'recent', label: '最近优先', checked: props.sort === 'recent' },
      { key: 'name', label: '按名称', checked: props.sort === 'name' }
    ]
  }
}

async function onMenuSelect(key) {
  const { kind, target } = menu.value
  if (kind === 'sort') {
    emit('sort', key)
  } else if (key === 'rename') {
    renamingId.value = target.id
    renameText.value = target.title || ''
    await nextTick()
    renameInput.value?.focus()
    renameInput.value?.select()
  } else if (['archive', 'restore', 'remove'].includes(key)) {
    emit('manage', target, key)
  }
}

function commitRename(conversation) {
  if (renamingId.value !== conversation.id) return
  const title = renameText.value.trim()
  renamingId.value = ''
  if (title && title !== conversation.title) emit('rename', { conversation, title })
}
function cancelRename() {
  renamingId.value = ''
}
</script>

<template>
  <div class="si">
    <div class="side-top">
      <EncoLogo />
      <span class="grow"></span>
      <button class="ib" title="收起侧栏" aria-label="收起侧栏" @click="emit('collapse')">
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M9 4v16"/></svg>
      </button>
    </div>

    <button class="nav nav-new" :disabled="running || busy" @click="emit('new-chat')">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>
      新对话
    </button>
    <button class="nav" @click="emit('search')">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
      搜索对话<span class="kbd">Ctrl K</span>
    </button>
    <button class="nav" :disabled="running || busy" @click="emit('growth')">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
        <path d="M12 21v-8C6 13 3 10 3 5c6 0 9 3 9 8Zm0 3c0-7 3-10 9-10 0 6-3 10-9 10ZM6 21h12"/>
      </svg>
      成长档案
    </button>
    <button class="nav" @click="emit('phone-data')">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
        <rect x="5" y="2" width="14" height="20" rx="3"/><path d="M10 18h4"/>
      </svg>
      手机数据
    </button>
    <!-- 暂停多 Agent 模式
    <button
      class="nav"
      :class="{ on: teamMode }"
      :disabled="running || busy || modeBusy || !teamAvailable"
      :aria-pressed="teamMode"
      :title="teamAvailable ? (teamMode ? '已开启：主管可以把任务派给成员' : '开启后主管可以把任务派给成员') : '当前会话不支持多 Agent 模式'"
      @click="emit('team-mode', !teamMode)">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="5" r="2.5"/><circle cx="5" cy="19" r="2.5"/><circle cx="19" cy="19" r="2.5"/><path d="M12 7.5V12M12 12l-5.2 4.6M12 12l5.2 4.6"/></svg>
      多 Agent 模式<span class="kbd">{{ teamMode ? '已开启' : '已关闭' }}</span>
    </button>
    -->

    <div class="side-scroll">
      <div class="sec">对话记录</div>
      <div v-if="error" class="side-err">
        <span>{{ error }}</span>
        <button class="link" @click="emit('retry')">重试</button>
      </div>

      <div v-for="group in groups" :key="group.key" class="grp" :class="{ shut: shut.has(group.key) }">
        <div class="gr">
          <button class="gh" :title="group.path || ''" :aria-expanded="!shut.has(group.key)" @click="toggleGroup(group.key)">
            <svg class="chev" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>
            <span class="gh-name">{{ group.name }}</span>
            <span v-if="group.archived">{{ group.items.length }}</span>
            <i v-if="group.isCurrent" class="cur" title="当前工作区"></i>
          </button>
          <div class="acts">
            <button class="ib sm" title="排序" aria-label="排序" @click="openSortMenu($event)">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path d="M4 7h16M7 12h10M10 17h4"/></svg>
            </button>
            <button v-if="!group.archived"
              class="ib sm"
              :title="group.path ? `在 ${group.name} 中新对话` : '无法确定工作区路径'"
              :aria-label="`在 ${group.name} 中新对话`"
              :disabled="running || busy || !group.path"
              @click.stop="emit('new-in', group.path)">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>
            </button>
          </div>
        </div>

        <div v-show="!shut.has(group.key)" class="items">
          <div v-if="!group.items.length" class="empty-g">还没有对话</div>
          <div
            v-for="item in group.items"
            :key="item.id"
            class="item"
            :class="{ on: activeId === item.id, menu: menu.open && menu.target?.id === item.conversation?.id, locked: running && !item.live }"
            role="button"
            tabindex="0"
            @click="item.live ? emit('open-live') : emit('open', item.conversation)"
            @keydown.enter.self="item.live ? emit('open-live') : emit('open', item.conversation)">
            <input
              v-if="renamingId === item.id"
              :ref="setRenameInput"
              v-model="renameText"
              class="rn"
              maxlength="100"
              @click.stop
              @keydown.enter.stop.prevent="commitRename(item.conversation)"
              @keydown.esc.stop.prevent="cancelRename"
              @blur="commitRename(item.conversation)">
            <span v-else class="t">{{ item.title }}</span>
            <template v-if="renamingId !== item.id">
              <i v-if="item.live" class="live" :class="{ idle: !running }"></i>
              <template v-else>
                <span v-if="item.fromPhone" class="from-phone" title="这条对话由手机上的任务发起">来自手机</span>
                <span v-else-if="item.conversation?.source === 'weixin'" class="from-phone">微信</span>
                <small>{{ item.time }}</small>
              </template>
              <button v-if="item.conversation" class="more" title="更多" aria-label="更多"
                :disabled="running || busy" @click="openItemMenu($event, item.conversation)">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>
              </button>
            </template>
          </div>
        </div>
      </div>

      <button v-if="hasMore" class="more-btn" :disabled="loading" @click="emit('more')">
        {{ loading ? '正在加载…' : '加载更多' }}
      </button>
    </div>

    <div class="side-foot">
      <span class="me">本机工作区</span>
      <span class="grow"></span>
      <button class="ib" title="设置" aria-label="设置" @click="emit('settings')">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>
      </button>
      <button class="ib" title="切换深浅色" aria-label="切换深浅色" @click="emit('theme')">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>
      </button>
    </div>

    <ContextMenu
      :open="menu.open"
      :anchor="menu.anchor"
      :items="menu.items"
      @select="onMenuSelect"
      @close="menu = { ...menu, open: false }" />
  </div>
</template>
