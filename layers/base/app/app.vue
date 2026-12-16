<script setup lang="ts">
const config = useRuntimeConfig()
const { t } = useI18n()
useHead(useLocaleHead())
useSeoMeta({
  title: config.public.name,
  ogTitle: config.public.name,
  description: () => t('description'),
  ogDescription: () => t('description'),
})

const appStore = useAppStore()
</script>

<template>
  <NuxtLayout>
    <NuxtPage />
  </NuxtLayout>
  <LazyTheConfirmation />
  <LazyTheLoading />
  <LazyTheNotifications />
  <LazyAuthCheck v-if="appStore.authPromise" />
</template>
