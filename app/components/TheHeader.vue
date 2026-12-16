<script setup lang="ts">
const { loggedIn, user, clear: clearSession } = useUserSession()

const config = useRuntimeConfig()

async function signout() {
  await clearSession()
  await navigateTo(useLocalePath()('/signin'))
}

watch(
  () => useRoute().path,
  () => {
    const navToggle = document.getElementById('nav-toggle') as HTMLInputElement
    if (navToggle) {
      navToggle.checked = false
    }
  },
)
</script>

<template>
  <nav class="p2 g2 fg">
    <NuxtLinkLocale
      :to="{ name: 'index' }"
      style="color: inherit"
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
    <input
      id="nav-toggle"
      type="checkbox"
      aria-label="Toggle menu"
    />
    <div class="content ml">
      <div
        v-if="loggedIn"
        class="dropdown -desktop right icon"
      >
        <span>
          <Icon
            name="lucide:user"
            size="24"
          />
        </span>
        <div class="p2 g2">
          <NuxtLinkLocale :to="{ name: 'user-auth' }">{{ $t('authentication') }}</NuxtLinkLocale>
          <NuxtLinkLocale
            v-if="user?.role === 'admin'"
            :to="{ name: 'admin-logs' }"
          >
            Logs
          </NuxtLinkLocale>
          <button @click="signout">
            {{ $t('signout') }}
          </button>
        </div>
      </div>
    </div>
    <label
      class="toggle ml"
      for="nav-toggle"
      aria-label="menu"
    >
      <span />
      <span />
      <span />
    </label>
  </nav>
</template>
