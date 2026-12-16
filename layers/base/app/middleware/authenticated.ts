export default defineNuxtRouteMiddleware((to) => {
  const { loggedIn } = useUserSession()

  if (!loggedIn.value) {
    if (useRouteBaseName()(to) === 'signin') return
    // to.fullPath keeps the locale prefix, the sign-in page stays in the same language
    const redirectUrl =
      useLocalePath()('/signin') +
      (to.fullPath !== '/' ? '?goto=' + encodeURIComponent(to.fullPath) : '')
    return navigateTo(redirectUrl, { replace: true })
  }
})
