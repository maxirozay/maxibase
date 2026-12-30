<script setup lang="ts">
const appStore = useAppStore()

function colorClass(type?: string) {
  return type === 'error' ? 'danger' : type
}
</script>

<template>
  <TransitionGroup
    name="notifications"
    class="notifications flex-column fixed bottom right g2 m1"
    tag="div"
    aria-live="polite"
  >
    <div
      v-for="notification in appStore.notifications"
      :key="notification.id"
      :class="['flex-row group shadow', colorClass(notification.type) || 'fg']"
    >
      <NuxtLinkLocale
        v-if="notification.to"
        :to="notification.to"
        :class="['flex-auto flex-center px2 py1', colorClass(notification.type) || 'fg']"
        @click="appStore.removeNotification(notification.id)"
      >
        {{ $t(notification.message, notification.params ?? {}) }}
      </NuxtLinkLocale>
      <div
        v-else
        class="flex-auto flex-center px2 py1"
      >
        {{ $t(notification.message, notification.params ?? {}) }}
      </div>
      <button
        v-if="notification.isSticky"
        :class="[
          colorClass(notification.type),
          colorClass(notification.type) + '-border',
          'px2 py0',
        ]"
        @click="appStore.removeNotification(notification.id)"
      >
        <svg
          width="10"
          height="10"
          viewBox="0 0 10 10"
        >
          <line
            x1="0"
            y1="0"
            x2="10"
            y2="10"
            stroke="currentColor"
            stroke-width="2"
          />
          <line
            x1="0"
            y1="10"
            x2="10"
            y2="0"
            stroke="currentColor"
            stroke-width="2"
          />
        </svg>
      </button>
    </div>
  </TransitionGroup>
</template>

<style scoped>
.notifications {
  z-index: 999999;
  max-width: 400px;
}

.notifications-move,
.notifications-enter-active,
.notifications-leave-active {
  transition: all 0.3s ease-in-out;
}

.notifications-enter-from {
  transform: translateY(120%);
}

.notifications-leave-to {
  transform: translateX(100%);
}
</style>
