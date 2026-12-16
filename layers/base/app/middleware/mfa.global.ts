export default defineNuxtRouteMiddleware((to) => {
  const { loggedIn, user } = useUserSession()

  if (!loggedIn.value || !user.value?.requiresMfaSetup) return
  if (to.path.endsWith('/user/auth')) return

  return navigateTo(useLocalePath()('/user/auth'), { replace: true })
})
