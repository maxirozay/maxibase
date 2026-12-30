<script setup lang="ts">
const config = useRuntimeConfig()
const { t } = useI18n()
useSeoMeta({
  title: config.public.name,
  ogTitle: config.public.name,
  description: () => t('description'),
  ogDescription: () => t('description'),
})

const appStore = useAppStore()
</script>

<template>
  <div :inert="!!(appStore.confirmation || appStore.authPromise)">
    <NuxtLayout>
      <NuxtPage />
    </NuxtLayout>
  </div>
  <LazyTheConfirmation />
  <LazyTheLoading />
  <LazyTheNotifications />
  <LazyAuthCheck v-if="appStore.authPromise">
    <template #header>
      <p class="mt0 text-center">{{ $t('authCheck.confirmIdentity') }}</p>
    </template>
  </LazyAuthCheck>
</template>
