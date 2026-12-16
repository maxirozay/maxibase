<script setup>
const { locales, locale, setLocale } = useI18n()
</script>

<template>
  <select
    v-if="locales.length > 1"
    class="locales"
    :aria-label="$t('language', 2)"
    :id="$t('language', 2)"
    @change="setLocale($event.target.value)"
  >
    <option
      v-for="item in locales"
      :key="item.code"
      :value="item.code"
      :selected="item.code === locale"
    >
      {{ item.code.toUpperCase() }}
    </option>
  </select>
</template>

<style scoped>
.locales {
  width: 4em;
}
</style>
