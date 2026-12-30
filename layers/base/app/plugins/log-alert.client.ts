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
    const query = { type: 'error', from: new Date(seenAt).toISOString() }
    const { logs } = await $fetch('/api/admin/logs', {
      query: { ...query, source: 'server', to: new Date().toISOString(), limit: 1 },
    })
    if (!logs.length) return

    appStore.notify('newErrorLogs', 'error', {
      isSticky: true,
      to: { name: 'admin-logs', query },
    })
  }

  const adminId = computed(() =>
    user.value?.role === 'admin' && !user.value.requiresMfaSetup ? user.value.id : undefined,
  )
  onNuxtReady(() => {
    watch(adminId, (id) => id && checkLogs().catch(() => {}), { immediate: true })
  })
})
