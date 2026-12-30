const DAY = 24 * 60 * 60 * 1000

// tells the admins, when they connect, that the server logged errors since they last opened the logs
export default defineNuxtPlugin(() => {
  const { user } = useUserSession()
  const appStore = useAppStore()
  const router = useRouter()
  const getRouteBaseName = useRouteBaseName()

  async function checkLogs() {
    if (getRouteBaseName(router.currentRoute.value) === 'admin-logs') return

    const seenAt = Number(localStorage.getItem('logs-seen-at')) || Date.now() - 30 * DAY
    const from = new Date(seenAt).toISOString()
    const { hasErrors } = await $fetch('/api/admin/log-alert', { query: { from } })
    if (!hasErrors) return

    appStore.notify('newErrorLogs', 'error', {
      isSticky: true,
      to: { name: 'admin-logs', query: { type: 'error', from } },
    })
  }

  const adminId = computed(() =>
    user.value?.role === 'admin' && !user.value.requiresMfaSetup ? user.value.id : undefined,
  )
  onNuxtReady(() => {
    watch(adminId, (id) => id && checkLogs().catch(() => {}), { immediate: true })
  })
})
