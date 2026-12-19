export default defineNuxtPlugin(() => {
  const head = useLocaleHead()
  if (useRuntimeConfig().public.i18n.baseUrl || import.meta.prerender) {
    useHead(head)
    return
  }

  // Without a fixed URL the links use the domain of the request, an app can have one per tenant
  const trusted = import.meta.server && useRuntimeConfig().rateLimit.trustedProxies > 0
  const { origin } = useRequestURL({ xForwardedHost: trusted, xForwardedProto: trusted })
  const toAbsolute = (url: string) => new URL(url, origin).href

  useHead(() => ({
    ...head.value,
    link: head.value.link.map((link) => ({ ...link, href: toAbsolute(link.href) })),
    meta: head.value.meta.map((meta) =>
      meta.property === 'og:url' ? { ...meta, content: toAbsolute(meta.content) } : meta,
    ),
  }))
})
