export default defineNuxtRouteMiddleware((to) => {
  const { user } = useUserSession()

  if (!user.value) {
    // to.fullPath keeps the locale prefix, the sign-in page stays in the same language
    const redirectUrl =
      useLocalePath()('/signin') +
      (to.fullPath !== '/' ? '?goto=' + encodeURIComponent(to.fullPath) : '')
    return navigateTo(redirectUrl, { replace: true })
  } else if (user.value.role !== 'admin') {
    return createError({
      status: 403,
      statusText: 'Forbidden',
      message: 'You do not have permission to access this page.',
    })
  }
})
