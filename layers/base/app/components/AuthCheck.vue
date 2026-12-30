<script setup lang="ts">
import { WebAuthnAbortService } from '@simplewebauthn/browser'

const emits = defineEmits(['authenticated', 'cancel'])
const appStore = useAppStore()
const { t, locale } = useI18n()
const { loggedIn, user, fetch: fetchUserSession } = useUserSession()
const config = useRuntimeConfig()
const route = useRoute()
const magicToken = route.query.token as string | undefined
const email = ref('')
const password = ref('')
const otpRequested = ref(false)
const totp = ref('')
const recoveryCode = ref('')
const useRecoveryCode = ref(false)
const optionsFetched = ref(false)
const showPassword = ref(false)
const showAlternatives = ref(false)
const options = ref({
  hasOTP: true,
  hasPassword: false,
  hasTOTP: false,
  hasPasskey: false,
})
let isLoading = ref()
const isCode = computed(() => !options.value.hasPassword || otpRequested.value)

async function refreshSession() {
  await fetchUserSession()
  if (loggedIn.value) {
    appStore.authPromise?.resolve(true)
    emits('authenticated')
  }
  email.value = ''
}

const OTP_EMAIL_KEY = 'otpEmail'
const ssoEmail = useCookie('sso_email') // set when an SSO sign-in needs a second factor

async function requestOtp() {
  if (!email.value) return
  isLoading.value = true
  showAlternatives.value = false
  localStorage.setItem(OTP_EMAIL_KEY, email.value)
  try {
    await $fetch('/api/auth/otp/get', {
      method: 'POST',
      body: {
        email: email.value,
        locale: locale.value,
        goto: route.query.goto,
        path: route.path,
      },
    })
    password.value = ''
    otpRequested.value = true
  } catch (e: any) {
    // The last code is still valid. After an SSO sign-in there is only a token, no code.
    const alreadySent = e.data?.message === 'Wait a minute before requesting a new OTP.'
    if (alreadySent && !otpRequested.value && !magicToken) {
      password.value = ''
      otpRequested.value = true
    } else handleError(e)
  } finally {
    isLoading.value = false
  }
}

async function signInWithOtp() {
  isLoading.value = true
  try {
    await $fetch('/api/auth/otp/verify', {
      method: 'POST',
      body: { email: email.value, otp: password.value },
    })
    await refreshSession()
  } catch (e: any) {
    if ([400, 404].includes(e.status)) password.value = ''
    handleError(e)
  } finally {
    isLoading.value = false
  }
}

function firstFactor(): { otp: string } | { password: string } {
  if (password.value.length === 6 || password.value === magicToken) {
    return { otp: password.value }
  }
  return { password: password.value }
}

async function signInWithTOTP() {
  if (!email.value || !totp.value || !password.value) return
  isLoading.value = true
  try {
    await $fetch('/api/auth/totp/verify', {
      method: 'POST',
      body: { email: email.value, token: totp.value, ...firstFactor() },
    })
    await refreshSession()
    totp.value = ''
  } catch (e: any) {
    handleError(e)
  } finally {
    isLoading.value = false
  }
}

async function signInWithRecoveryCode() {
  if (!email.value || !recoveryCode.value || !password.value) return
  isLoading.value = true
  try {
    await $fetch('/api/auth/recovery/verify', {
      method: 'POST',
      body: {
        email: email.value,
        code: recoveryCode.value,
        locale: locale.value,
        ...firstFactor(),
      },
    })
    await refreshSession()
    recoveryCode.value = ''
  } catch (e: any) {
    handleError(e)
  } finally {
    isLoading.value = false
  }
}

async function signInWithPassword() {
  if (!email.value || !password.value) return
  isLoading.value = true
  try {
    await $fetch('/api/auth/password', {
      method: 'POST',
      body: { email: email.value, password: password.value },
    })
    await refreshSession()
    password.value = ''
  } catch (e: any) {
    handleError(e)
  } finally {
    isLoading.value = false
  }
}

function handleError(error: any) {
  appStore.notify(error.data?.message || 'Bad credentials', 'error')
}

const signInForm = useTemplateRef<HTMLFormElement>('signInForm')
let signInTimer: ReturnType<typeof setTimeout> | undefined

watch(totp, (value) => {
  const digits = value.replace(/\s/g, '')
  if (digits !== value) totp.value = digits
})

// Paste, change and submit can fire together: wait for the pasted value, then sign in once
function signIn() {
  clearTimeout(signInTimer)
  signInTimer = setTimeout(() => {
    if (!email.value || !password.value || isLoading.value) return
    // paste and change bypass the browser's check, which only guards the submit
    if (!signInForm.value?.reportValidity()) return
    if (useRecoveryCode.value) signInWithRecoveryCode()
    else if (totp.value) signInWithTOTP()
    else if (!options.value.hasPassword || 'otp' in firstFactor()) signInWithOtp()
    else signInWithPassword()
  }, 100)
}

const webAuthnEndpoints = {
  registerEndpoint: '/api/auth/webauthn/register',
  authenticateEndpoint: '/api/auth/webauthn/authenticate',
}
const { authenticate } = useWebAuthn(webAuthnEndpoints)
const { authenticate: authenticateWithAutofill, isAutofillSupported } = useWebAuthn({
  ...webAuthnEndpoints,
  useBrowserAutofill: true,
})

async function signInWithPasskey(userName?: string, autofill = false) {
  try {
    await (autofill ? authenticateWithAutofill() : authenticate(userName))
    await refreshSession()
  } catch (e: any) {
    // any other passkey prompt aborts the pending autofill request
    if (!['AbortError', 'NotAllowedError'].includes(e.name)) handleError(e)
  }
}

async function getSignInOptions(email: string) {
  isLoading.value = true
  try {
    options.value = await $fetch<typeof options.value>('/api/auth/options', {
      method: 'POST',
      body: { email },
    })
    if (magicToken) {
      password.value = magicToken
      if (!options.value.hasTOTP) await signInWithOtp()
    } else if (options.value.hasPasskey) {
      await signInWithPasskey(email)
    } else if (!options.value.hasPassword) {
      await requestOtp()
    }
    optionsFetched.value = true
  } catch (e: any) {
    handleError(e)
  } finally {
    isLoading.value = false
  }
}

function usePassword() {
  showAlternatives.value = false
  otpRequested.value = false
  password.value = ''
}

const alternatives = computed(() => {
  const { hasPassword, hasPasskey, hasTOTP } = options.value
  const list: { label: string; action: () => void }[] = []
  if (hasPasskey) {
    list.push({ label: t('authCheck.passkey'), action: () => signInWithPasskey(email.value) })
  }
  if (!isCode.value) list.push({ label: t('authCheck.getCode'), action: requestOtp })
  else if (hasPassword) list.push({ label: t('authCheck.usePassword'), action: usePassword })
  if (hasTOTP || hasPasskey) {
    list.push({
      label: useRecoveryCode.value ? t('cancel') : t('authCheck.useRecoveryCode'),
      action: () => (useRecoveryCode.value = !useRecoveryCode.value),
    })
  }
  return list
})

async function changeEmail() {
  optionsFetched.value = false
  showAlternatives.value = false
  showPassword.value = false
  otpRequested.value = false
  useRecoveryCode.value = false
  password.value = ''
  totp.value = ''
  recoveryCode.value = ''
  await startPasskeyAutofill()
}

async function startPasskeyAutofill() {
  if (await isAutofillSupported()) signInWithPasskey(undefined, true)
}

const pasteFields = { password, totp, recoveryCode }

async function pasteTo(field: keyof typeof pasteFields) {
  try {
    pasteFields[field].value = (await navigator.clipboard.readText()).trim()
    signIn()
  } catch (e) {
    appStore.notify(t('authCheck.clipboardPermission'), 'error')
  }
}

onMounted(async () => {
  email.value =
    user.value?.email || ssoEmail.value || (magicToken && localStorage.getItem(OTP_EMAIL_KEY)) || ''
  ssoEmail.value = null
  if (email.value) {
    if (magicToken) localStorage.removeItem(OTP_EMAIL_KEY)
    await getSignInOptions(email.value)
  } else {
    await startPasskeyAutofill()
  }
})

onBeforeUnmount(() => WebAuthnAbortService.cancelCeremony())
</script>

<template>
  <div class="modal">
    <div class="signin p3 mx">
      <slot name="header"></slot>
      <form
        v-if="optionsFetched"
        ref="signInForm"
        class="flex-column g2"
        @submit.prevent="signIn"
      >
        <input
          v-show="false"
          type="email"
          :value="email"
          autocomplete="username email"
        />
        <div
          v-if="otpRequested || !user?.email"
          class="flex-row flex-center g1"
        >
          <span style="overflow-wrap: anywhere">
            {{ otpRequested ? $t('authCheck.otpSent', { email }) : email }}
          </span>
          <button
            v-if="!user?.email"
            type="button"
            class="secondary-button flex-center p1"
            :title="$t('userAuth.changeEmail') as string"
            :disabled="isLoading"
            @click="changeEmail"
          >
            <Icon name="lucide:pencil" />
          </button>
        </div>
        <div>
          <label for="password">
            {{ isCode ? $t('authCheck.emailCode') : $t('password') }}
          </label>
          <div class="group flex-row">
            <input
              id="password"
              v-model.trim="password"
              :type="showPassword || (isCode && password !== magicToken) ? 'text' : 'password'"
              :disabled="isLoading"
              :autocomplete="
                !isCode ? 'current-password' : options.hasTOTP ? 'off' : 'one-time-code'
              "
              :inputmode="isCode ? 'numeric' : undefined"
              :pattern="
                otpRequested
                  ? '[0-9]{6}'
                  : `[0-9]{6}|.{${config.public.password.min},${config.public.password.max}}`
              "
              required
              @paste="signIn"
            />
            <button
              v-if="!isCode"
              type="button"
              class="flex-center"
              :title="$t('showPassword') as string"
              :aria-pressed="showPassword"
              @click="showPassword = !showPassword"
            >
              <Icon :name="showPassword ? 'lucide:eye-off' : 'lucide:eye'" />
            </button>
            <button
              type="button"
              class="flex-center"
              :title="$t('paste') as string"
              @click="pasteTo('password')"
            >
              <Icon name="lucide:clipboard-paste" />
            </button>
          </div>
        </div>
        <div v-if="useRecoveryCode">
          <label for="recovery-code">{{ $t('authCheck.recoveryCode') }}</label>
          <div class="group flex-row">
            <input
              id="recovery-code"
              v-model.trim="recoveryCode"
              type="text"
              :disabled="isLoading || !password"
              autocomplete="off"
              autocapitalize="none"
              pattern="[0-9a-fA-F]{5}-?[0-9a-fA-F]{5}"
              required
              @paste="signIn"
            />
            <button
              type="button"
              class="flex-center"
              :title="$t('paste') as string"
              :disabled="isLoading || !password"
              @click="pasteTo('recoveryCode')"
            >
              <Icon name="lucide:clipboard-paste" />
            </button>
          </div>
        </div>
        <div v-else-if="options.hasTOTP">
          <label for="totp">{{ $t('authCheck.authenticatorCode') }}</label>
          <div class="group flex-row">
            <input
              id="totp"
              v-model.trim="totp"
              type="text"
              :disabled="isLoading"
              autocomplete="one-time-code"
              inputmode="numeric"
              pattern="[0-9]{6}"
              required
              @paste="signIn"
              @change="signIn"
            />
            <button
              type="button"
              class="flex-center"
              :title="$t('paste') as string"
              :disabled="isLoading"
              @click="pasteTo('totp')"
            >
              <Icon name="lucide:clipboard-paste" />
            </button>
          </div>
        </div>
        <button
          type="submit"
          :disabled="
            isLoading || !password || (useRecoveryCode ? !recoveryCode : options.hasTOTP && !totp)
          "
          :class="['w my1', isLoading ? 'spin' : '']"
        >
          {{ $t('authCheck.signin') }}
        </button>
        <button
          v-if="isCode"
          type="button"
          class="secondary-button"
          :disabled="isLoading"
          @click="requestOtp"
        >
          {{ otpRequested ? $t('authCheck.resendCode') : $t('authCheck.getCode') }}
        </button>
        <button
          v-if="alternatives.length > 1 && !showAlternatives"
          type="button"
          class="secondary-button"
          :disabled="isLoading"
          @click="showAlternatives = true"
        >
          {{ $t('authCheck.otherWays') }}
        </button>
        <template v-else>
          <button
            v-for="{ label, action } in alternatives"
            :key="label"
            type="button"
            class="signin-method flex-center w mb1 fg b"
            style="font-weight: normal"
            :disabled="isLoading"
            @click="action"
          >
            {{ label }}
          </button>
        </template>
      </form>
      <form
        v-else
        class="flex-column g2"
        @submit.prevent="getSignInOptions(email)"
      >
        <label for="email">
          {{ $t('email') }}
          <input
            id="email"
            v-model.trim="email"
            type="email"
            required
            :disabled="isLoading"
            autocomplete="username webauthn"
          />
        </label>
        <button
          :class="['w', isLoading ? 'spin' : '']"
          :disabled="isLoading || !email.includes('@')"
        >
          {{ $t('continue') }}
        </button>
      </form>
      <div
        v-if="!optionsFetched"
        class="flex-column"
      >
        <span class="text-center muted-text my1">{{ $t('or') }}</span>
        <button
          type="button"
          class="signin-method flex-center g2 w mb1 fg b"
          style="font-weight: normal"
          @click="signInWithPasskey()"
        >
          <Icon name="lucide:key-round" />
          {{ $t('authCheck.passkey') }}
        </button>
        <slot name="footer"></slot>
      </div>
      <button
        v-if="appStore.authPromise"
        type="button"
        class="secondary-button mt2 w"
        :disabled="isLoading"
        @click="(appStore.authPromise.resolve(false), emits('cancel'))"
      >
        {{ $t('cancel') }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.signin {
  box-sizing: border-box;
  width: min(400px, 100vw - (var(--g-padding-l) + var(--g-padding-r)) * var(--g-padding-ratio2));
}

.group > button {
  background: var(--g-input-bg);
  color: var(--g-input-color);
}

.secondary-button {
  background: none;
  border: none;
  color: inherit;
}

.signin-method,
:slotted(.signin-method) {
  height: 40px;
  border-radius: var(--g-border-radius);
  font-size: 14px;
  color: inherit;
  cursor: pointer;
}

.signin-method:hover,
:slotted(.signin-method:hover) {
  border-color: var(--g-active);
}

.signin-method > :is(img, .iconify),
:slotted(.signin-method) > :is(img, .iconify) {
  width: 20px;
  height: 20px;
}
</style>
