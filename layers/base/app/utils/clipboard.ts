export async function copyToClipboard(text: string) {
  // called from event handlers, outside setup, where useI18n is not available
  const { t } = useNuxtApp().$i18n
  const appStore = useAppStore()
  await navigator.clipboard.writeText(text)
  appStore.notify(t('copied'), 'success')
}
