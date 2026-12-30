<script setup lang="ts">
const { t } = useI18n()
const config = useRuntimeConfig()
const pageTitle = computed(() => t('signin.title', { name: config.public.name }))
useSeoMeta({
  title: pageTitle,
  ogTitle: pageTitle,
})

definePageMeta({
  layout: 'simple',
  middleware: [
    (to) => {
      const { user } = useUserSession()

      if (user.value?.email) {
        return navigateTo(safePath(to.query.goto), { replace: true })
      }
    },
  ],
})
const route = useRoute()
const appStore = useAppStore()
const { fetch: fetchUserSession } = useUserSession()

async function signInAnonymously() {
  appStore.setLoading(true)
  try {
    await $fetch('/api/auth/anonymous', {
      method: 'POST',
    })
    await fetchUserSession()
    await navigateTo(safePath(route.query.goto), { replace: true })
  } catch (e: any) {
    appStore.notify(e.data?.message || e.message, 'error')
  } finally {
    appStore.setLoading(false)
  }
}
</script>

<template>
  <div class="page" />
  <div
    class="absolute top w p2 flex-row flex-center"
    style="z-index: 99999"
  >
    <NuxtLinkLocale
      :to="{ name: 'index' }"
      style="color: var(--g-bg-contrast)"
    >
      <img
        v-if="config.public.logo"
        :src="config.public.logo"
        :alt="config.public.name"
        height="42"
        style="display: block"
      />
      <span v-else>{{ config.public.name }}</span>
    </NuxtLinkLocale>
    <LocaleSwitcher class="ml" />
  </div>
  <AuthCheck @authenticated="navigateTo(safePath(route.query.goto), { replace: true })">
    <template #header>
      <h1 class="text-center">{{ pageTitle }}</h1>
    </template>
    <template #footer>
      <div
        v-if="config.public.oauth.microsoft || config.public.anonymousSignup"
        class="flex-column"
      >
        <a
          v-if="config.public.oauth.microsoft"
          href="/auth/microsoft"
          class="signin-method b flex-center g2 mb1"
        >
          <img
            src="/images/auth/microsoft.svg"
            alt=""
          />
          {{ $t('signin.continueWith') }} Microsoft
        </a>
        <button
          v-if="config.public.anonymousSignup"
          type="button"
          class="w"
          style="
            background: none;
            border: none;
            color: inherit;
            font-weight: normal;
            font-size: 14px;
          "
          :disabled="appStore.isLoading"
          @click="signInAnonymously"
        >
          {{ $t('signin.continueAsGuest') }}
        </button>
      </div>
      <p
        v-if="config.public.legal.termsUrl || config.public.legal.privacyUrl"
        class="text-center muted-text mt2 mb0"
        style="font-size: 12px"
      >
        {{ $t('signin.legal.accept') }}
        <a
          v-if="config.public.legal.termsUrl"
          :href="config.public.legal.termsUrl"
          target="_blank"
          rel="noopener"
          >{{ $t('signin.legal.terms') }}</a
        >
        <template v-if="config.public.legal.termsUrl && config.public.legal.privacyUrl">
          {{ ` ${$t('signin.legal.and')} ` }}
        </template>
        <a
          v-if="config.public.legal.privacyUrl"
          :href="config.public.legal.privacyUrl"
          target="_blank"
          rel="noopener"
          >{{ $t('signin.legal.privacy') }}</a
        >.
      </p>
    </template>
  </AuthCheck>
</template>

<style scoped>
.page {
  box-shadow: inset 0 0 40vh var(--g-fg);
  height: 100dvh;
}
</style>
