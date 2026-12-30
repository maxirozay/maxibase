<script setup lang="ts">
import QRCode from 'qrcode'
import { sendSignal } from '@simplewebauthn/browser'

definePageMeta({
  middleware: ['authenticated'],
})

const appStore = useAppStore()
const { user, fetch: fetchUserSession } = useUserSession()
const passwordPolicy = useRuntimeConfig().public.password
type AuthInfo = {
  credentials: { id: string; name: string }[]
  hasPassword: boolean
  hasTOTP: boolean
  recoveryCodes: number
  devices: {
    id: string
    userAgent: string | null
    ipAddress: string | null
    isSameNetwork: boolean
    firstSignInAt: string | null
    lastActiveAt: string
    isCurrent: boolean
  }[]
  forceMfa: boolean
}

const auth = ref<AuthInfo>({
  credentials: [],
  hasPassword: false,
  hasTOTP: false,
  recoveryCodes: 0,
  devices: [],
  forceMfa: false,
})
const recoveryCodes = ref<string[]>([])
const TOTPSecret = ref('')
const TOTPCode = ref('')
const TOTPToken = computed(() => TOTPCode.value.replace(/\s/g, ''))
const isConfirmingTOTP = ref(false)
const password1 = ref('')
const password2 = ref('')
const showPasswordChange = ref(false)
const signOutOthers = ref(false)
const showPassword1 = ref(false)
const showPassword2 = ref(false)
const showTOTP = ref(false)
const newEmail = ref('')
const emailCode = ref('')
const emailCodeSent = ref(false)
const { clear: clearSession } = useUserSession()
const { t, locale } = useI18n()
const localePath = useLocalePath()

const isMfaSetup = computed(() => user.value?.requiresMfaSetup === true)

async function checkAuth() {
  return appStore.checkAuth()
}

const isCurrentEmail = computed(() => {
  const value = newEmail.value.toLowerCase()
  return !value || value === user.value?.email?.toLowerCase()
})

const isPasswordValid = computed(() => {
  return password1.value.length >= passwordPolicy.min
})

const canRemovePasskey = computed(
  () => !auth.value?.forceMfa || auth.value.hasTOTP || auth.value.credentials.length > 1,
)
const canDisableTOTP = computed(() => !auth.value?.forceMfa || auth.value.credentials.length > 0)
const hasSecondFactor = computed(() => auth.value.hasTOTP || auth.value.credentials.length > 0)

async function getAuth() {
  try {
    auth.value = await $fetch<AuthInfo>('/api/auth')
  } catch (e: any) {
    appStore.notify(e?.data?.message || e?.message, 'error')
  }
}

const { register } = useWebAuthn({
  registerEndpoint: '/api/auth/webauthn/register',
})

async function registerPasskey() {
  try {
    if (!(await checkAuth())) return
    const isFirstFactor = !hasSecondFactor.value
    await register({ userName: user.value!.email! })
    await getAuth()
    appStore.notify('saved', 'success')
    if (isFirstFactor) await offerRecoveryCodes()
    if (isMfaSetup.value) {
      await fetchUserSession()
      if (!user.value?.requiresMfaSetup) await navigateTo(localePath('index'), { replace: true })
    }
  } catch (e: any) {
    if (e.name === 'NotAllowedError') return // cancelled or timed out
    appStore.notify(e?.data?.message || e?.message, 'error')
  }
}

async function setPasskeyName(name: string, credentialId: string) {
  try {
    if (!(await checkAuth())) return
    await $fetch('/api/auth/webauthn', {
      method: 'POST',
      body: { name, credentialId },
    })
    appStore.notify('saved', 'success')
  } catch (e: any) {
    appStore.notify(e?.data?.message || e?.message, 'error')
  }
}

async function deletePasskey(credentialId: string) {
  try {
    if (!(await appStore.confirm(t('userAuth.confirmDeletePasskey'))) || !(await checkAuth()))
      return
    await $fetch('/api/auth/webauthn', {
      method: 'DELETE',
      body: { credentialId },
    })
    // asks the password manager to drop the passkey, the server has forgotten it
    sendSignal({
      signalName: 'unknownCredential',
      rpID: location.hostname,
      credentialID: credentialId,
    }).catch(() => {})
    await getAuth()
    appStore.notify('deleted', 'success')
  } catch (e: any) {
    appStore.notify(e?.data?.message || e?.message, 'error')
  }
}

async function requestEmailChange() {
  try {
    await $fetch('/api/auth/email/get', {
      method: 'POST',
      body: { email: newEmail.value, locale: locale.value },
    })
    emailCodeSent.value = true
  } catch (e: any) {
    appStore.notify(e?.data?.message || e?.message, 'error')
  }
}

async function confirmEmailChange() {
  if (emailCode.value.length !== 6) return
  try {
    if (!(await checkAuth())) return
    await $fetch('/api/auth/email/verify', {
      method: 'POST',
      body: { email: newEmail.value, otp: emailCode.value, locale: locale.value },
    })
    await fetchUserSession()
    emailCodeSent.value = false
    emailCode.value = ''
    appStore.notify('saved', 'success')
  } catch (e: any) {
    if ((e?.status ?? e?.statusCode) === 409) {
      emailCodeSent.value = false
      emailCode.value = ''
    }
    appStore.notify(e?.data?.message || e?.message, 'error')
  }
}

async function setPassword() {
  try {
    if (!(await checkAuth())) return
    await $fetch('/api/auth', {
      method: 'POST',
      body: { password: password1.value, locale: locale.value, signOutOthers: signOutOthers.value },
    })
    password1.value = ''
    password2.value = ''
    signOutOthers.value = false
    showPasswordChange.value = false
    auth.value.hasPassword = true
    appStore.notify('saved', 'success')
  } catch (e: any) {
    appStore.notify(e?.data?.message || e?.message, 'error')
  }
}

function toggleTOTP() {
  if (auth.value?.hasTOTP) disableTOTP()
  else showTOTPSecret()
}

async function showTOTPSecret() {
  try {
    if (!(await checkAuth())) {
      return
    }
    const response = await $fetch<{ secret: string }>('/api/auth/totp/generate')
    TOTPCode.value = ''
    showTOTP.value = true
    TOTPSecret.value = response.secret
    await nextTick()
    const canvas = document.getElementById('totp-qrcode') as HTMLCanvasElement

    const config = useRuntimeConfig()
    const issuer = config.public.name
    const uri = `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(user.value!.email!)}?secret=${TOTPSecret.value}&issuer=${encodeURIComponent(issuer)}`
    QRCode.toCanvas(canvas, uri)
  } catch (e: any) {
    showTOTP.value = false
    appStore.notify(e?.data?.message || e?.message, 'error')
  }
}

async function confirmTOTP() {
  if (isConfirmingTOTP.value || TOTPToken.value.length !== 6) return
  isConfirmingTOTP.value = true
  try {
    if (!(await checkAuth())) return
    const isFirstFactor = !hasSecondFactor.value
    await $fetch('/api/auth/totp/confirm', {
      method: 'POST',
      body: { secret: TOTPSecret.value, token: TOTPToken.value },
    })
    TOTPSecret.value = ''
    TOTPCode.value = ''
    auth.value.hasTOTP = true
    showTOTP.value = false
    if (isFirstFactor) await offerRecoveryCodes()
    if (isMfaSetup.value) {
      await fetchUserSession()
      if (!user.value?.requiresMfaSetup) await navigateTo(localePath('index'), { replace: true })
    }
  } catch (e: any) {
    appStore.notify(e?.data?.message || e?.message, 'error')
  } finally {
    isConfirmingTOTP.value = false
  }
}

function confirmPastedTOTP() {
  setTimeout(confirmTOTP)
}

async function disableTOTP() {
  try {
    if (!(await appStore.confirm(t('userAuth.disableTOTP'))) || !(await checkAuth())) return
    await $fetch('/api/auth/totp/disable', { method: 'POST' })
    TOTPCode.value = ''
    auth.value.hasTOTP = false
    showTOTP.value = false
  } catch (e: any) {
    appStore.notify(e?.data?.message || e?.message, 'error')
  }
}

async function generateRecoveryCodes() {
  try {
    if (auth.value.recoveryCodes && !(await appStore.confirm(t('userAuth.replaceRecoveryCodes'))))
      return
    if (!(await checkAuth())) return
    const response = await $fetch<{ codes: string[] }>('/api/auth/recovery/generate', {
      method: 'POST',
    })
    recoveryCodes.value = response.codes
    auth.value.recoveryCodes = response.codes.length
  } catch (e: any) {
    appStore.notify(e?.data?.message || e?.message, 'error')
  }
}

let recoveryCodesClosed: (() => void) | undefined

function closeRecoveryCodes() {
  recoveryCodes.value = []
  recoveryCodesClosed?.()
}

// Resolves once the codes are closed, so the MFA setup redirect does not hide them
async function offerRecoveryCodes() {
  if (auth.value.recoveryCodes) return
  if (!(await appStore.confirm(t('userAuth.offerRecoveryCodes')))) return
  await generateRecoveryCodes()
  if (!recoveryCodes.value.length) return
  await new Promise<void>((resolve) => (recoveryCodesClosed = resolve))
  recoveryCodesClosed = undefined
}

function formatDate(date: string) {
  return new Date(date).toLocaleDateString(locale.value)
}

async function signOutDevice(id: string) {
  if (!(await appStore.confirm(t('userAuth.confirmSignOutDevice')))) return
  try {
    if (!(await checkAuth())) return
    await $fetch('/api/auth/device', {
      method: 'DELETE',
      body: { id },
    })
    appStore.notify('deleted', 'success')
  } catch (e: any) {
    appStore.notify(e?.data?.message || e?.message, 'error')
  }
  await getAuth()
}

async function deleteRefreshTokens() {
  if (!(await appStore.confirm(t('userAuth.confirmSignOutAll')))) return
  if (!(await checkAuth())) return
  appStore.setLoading(true)
  try {
    await $fetch('/api/auth/refresh', {
      method: 'DELETE',
    })
    await clearSession()
    navigateTo(localePath('index'))
  } catch (e: any) {
    appStore.notify(e?.data?.message || e?.message, 'error')
  } finally {
    appStore.setLoading(false)
  }
}

onMounted(getAuth)
</script>

<template>
  <div class="portrait px2">
    <template v-if="isMfaSetup">
      <div class="p2 my2 text-center">
        <b>{{ $t('userAuth.mfaRequired') }}</b>
        <p class="m0">{{ $t('userAuth.mfaRequiredDescription') }}</p>
      </div>

      <button
        class="w mb2"
        @click="registerPasskey"
      >
        {{ $t('userAuth.registerPasskey') }}
      </button>
      <button
        class="w fg fg-border"
        @click="toggleTOTP"
      >
        {{ $t('userAuth.setupTotp') }}
      </button>
    </template>

    <template v-else>
      <h1>{{ $t('authentication') }}</h1>

      <section>
        <form @submit.prevent="requestEmailChange">
          <label for="email">
            {{ $t('email') }}
            <div class="group flex-row">
              <input
                id="email"
                type="email"
                autocapitalize="none"
                v-model.trim="newEmail"
                :placeholder="user?.email"
              />
              <button
                class="flex-center fg"
                :title="$t('userAuth.changeEmail') as string"
                :disabled="isCurrentEmail"
                type="submit"
              >
                <Icon name="lucide:save" />
              </button>
            </div>
          </label>
        </form>
        <div
          v-if="emailCodeSent"
          class="modal"
          @click.self="emailCodeSent = false"
        >
          <div
            class="p3"
            style="max-width: min(400px, 90vw)"
          >
            <form
              class="flex-column g2"
              @submit.prevent="confirmEmailChange"
            >
              <label for="email-code">{{ $t('authCheck.emailCode') }}</label>
              <input
                id="email-code"
                v-model.trim="emailCode"
                type="text"
                autocomplete="one-time-code"
                maxlength="6"
                required
              />
              <p class="muted-text">
                {{ $t('userAuth.emailChangeCodeSent', { email: newEmail }) }}
              </p>
              <div class="flex-row g1">
                <button
                  type="button"
                  class="fg"
                  @click="emailCodeSent = false"
                >
                  {{ $t('cancel') }}
                </button>
                <button
                  type="submit"
                  class="ml"
                  :disabled="emailCode.length !== 6"
                >
                  {{ $t('save') }}
                </button>
              </div>
            </form>
          </div>
        </div>
        <form
          class="mt1"
          @submit.prevent="showPasswordChange = true"
        >
          <label for="password1">
            {{ $t('password') }}
            <div class="group flex-row">
              <input
                :type="showPassword1 ? 'text' : 'password'"
                id="password1"
                v-model.trim="password1"
                autocomplete="new-password"
                :minlength="passwordPolicy.min"
                :maxlength="passwordPolicy.max"
                required
                :placeholder="auth?.hasPassword ? '************' : ''"
              />
              <button
                class="flex-center fg"
                type="button"
                :title="$t('showPassword') as string"
                :aria-pressed="showPassword1"
                @click="showPassword1 = !showPassword1"
              >
                <Icon :name="showPassword1 ? 'lucide:eye-off' : 'lucide:eye'" />
              </button>
              <button
                class="fg flex-center"
                :title="$t('userAuth.changePassword') as string"
                type="submit"
                :disabled="!isPasswordValid"
              >
                <Icon name="lucide:save" />
              </button>
            </div>
            <small :class="password1.length < passwordPolicy.min ? 'warning-text' : 'success-text'">
              {{ $t('userAuth.passwordPolicy', { count: passwordPolicy.min }) }}
            </small>
          </label>
        </form>
        <p
          v-if="!auth?.hasTOTP && !auth?.forceMfa"
          class="muted-text mt0"
        >
          {{ $t('userAuth.passwordNoTOTP') }}
        </p>
        <div
          v-if="showPasswordChange"
          class="modal"
          @click.self="showPasswordChange = false"
        >
          <div
            class="p3"
            style="max-width: min(400px, 90vw)"
          >
            <form
              class="flex-column g2"
              @submit.prevent="setPassword"
            >
              <input
                v-show="false"
                type="email"
                :value="user?.email"
                autocomplete="username email"
              />
              <label for="password2">{{ $t('confirm') }} {{ $t('password') }}</label>
              <div class="flex-row group">
                <input
                  :type="showPassword2 ? 'text' : 'password'"
                  id="password2"
                  v-model.trim="password2"
                  autocomplete="new-password"
                  :minlength="passwordPolicy.min"
                  :maxlength="passwordPolicy.max"
                  required
                />
                <button
                  class="flex-center fg"
                  type="button"
                  :title="$t('showPassword') as string"
                  :aria-pressed="showPassword2"
                  @click="showPassword2 = !showPassword2"
                >
                  <Icon :name="showPassword2 ? 'lucide:eye-off' : 'lucide:eye'" />
                </button>
              </div>
              <label>
                <input
                  v-model="signOutOthers"
                  type="checkbox"
                  class="mr1"
                />
                {{ $t('userAuth.signOutOthers') }}
              </label>
              <div class="flex-row g1 mt1">
                <button
                  type="button"
                  class="fg"
                  @click="showPasswordChange = false"
                >
                  {{ $t('cancel') }}
                </button>
                <button
                  type="submit"
                  class="ml"
                  :disabled="password1 !== password2 || !isPasswordValid"
                >
                  {{ $t('save') }}
                </button>
              </div>
            </form>
          </div>
        </div>
      </section>

      <section>
        <h2>{{ $t('userAuth.2fa') }}</h2>
        <h3>
          <label for="totp">{{ $t('userAuth.authenticatorApp') }}</label>
          <input
            type="checkbox"
            id="totp"
            class="ml1"
            :checked="!!auth?.hasTOTP"
            :disabled="!canDisableTOTP"
            :title="canDisableTOTP ? '' : ($t('userAuth.lastFactor') as string)"
            @click.prevent="toggleTOTP"
          />
        </h3>
        <h3>{{ $t('userAuth.passkeys') }}</h3>
        <form
          v-for="credential in auth?.credentials || []"
          :key="credential.id"
          @submit.prevent="setPasskeyName(credential.name, credential.id)"
        >
          <div class="flex-row group mt1">
            <input
              type="text"
              v-model="credential.name"
              maxlength="64"
              name="passkey-name"
              autocomplete="off"
              :aria-label="$t('userAuth.passkeyName')"
            />
            <button
              type="button"
              class="bg danger-text flex-center"
              :disabled="!canRemovePasskey"
              :title="canRemovePasskey ? '' : ($t('userAuth.lastFactor') as string)"
              @click="deletePasskey(credential.id)"
            >
              <Icon name="lucide:trash" />
            </button>
            <button class="flex-center fg"><Icon name="lucide:save" /></button>
          </div>
        </form>
        <button
          class="my1 w"
          :disabled="auth?.credentials.length >= 4"
          :title="
            auth?.credentials.length >= 4
              ? ($t('userAuth.passkeyLimit') as string)
              : ($t('userAuth.registerPasskey') as string)
          "
          @click="registerPasskey"
        >
          {{ $t('userAuth.registerPasskey') }}
        </button>

        <h3>{{ $t('userAuth.recoveryCodes') }}</h3>
        <p class="muted-text mt0">
          {{ $t('userAuth.recoveryCodesDescription') }}
          <span
            v-if="hasSecondFactor"
            :class="auth.recoveryCodes < 5 ? 'danger-text' : ''"
          >
            {{ $t('userAuth.recoveryCodesLeft', { count: auth.recoveryCodes }) }}
          </span>
        </p>
        <button
          class="w"
          :disabled="!hasSecondFactor"
          :title="hasSecondFactor ? '' : ($t('userAuth.recoveryCodesRequireFactor') as string)"
          @click="generateRecoveryCodes"
        >
          {{ $t('userAuth.generateRecoveryCodes') }}
        </button>
      </section>

      <section>
        <h2>{{ $t('userAuth.devices') }}</h2>
        <div
          v-for="device in auth.devices"
          :key="device.id"
          class="flex-row g2 mt1 group fg fg-border"
        >
          <div
            :title="device.userAgent ?? ''"
            class="p2"
          >
            {{ getDeviceName(device.userAgent) || $t('userAuth.unknownDevice') }}
            <template v-if="device.firstSignInAt">
              {{ $t('userAuth.deviceSince', { date: formatDate(device.firstSignInAt) }) }}
            </template>
            <br />
            <small class="muted-text">
              {{
                device.isCurrent
                  ? $t('userAuth.currentDevice')
                  : $t('userAuth.lastActive', { date: formatDate(device.lastActiveAt) })
              }}
              <template v-if="device.ipAddress">
                <br />
                IP: {{ device.ipAddress }}
                <template v-if="device.isSameNetwork && !device.isCurrent">
                  ({{ $t('userAuth.sameNetwork') }})
                </template>
              </template>
            </small>
          </div>
          <button
            v-if="!device.isCurrent"
            type="button"
            class="ml bg danger-text flex-center"
            :title="$t('userAuth.signOutDevice') as string"
            @click="signOutDevice(device.id)"
          >
            <Icon name="lucide:trash" />
          </button>
        </div>
      </section>
      <div class="flex-row my3">
        <button
          class="ml bg danger-text danger-border"
          @click="deleteRefreshTokens"
        >
          {{ $t('userAuth.deleteRefreshTokens') }}
        </button>
      </div>
    </template>

    <div
      v-if="recoveryCodes.length"
      class="modal"
    >
      <div
        class="p3"
        style="max-width: min(400px, 90vw)"
      >
        <p class="mt0">{{ $t('userAuth.recoveryCodesSave') }}</p>
        <ul
          class="text-center p0"
          style="list-style: none; font-family: monospace; columns: 2"
        >
          <li
            v-for="code in recoveryCodes"
            :key="code"
          >
            {{ code }}
          </li>
        </ul>
        <div class="flex-row g1">
          <button
            class="fg fg-border"
            @click="copyToClipboard(recoveryCodes.join('\n'))"
          >
            {{ $t('copy') }}
          </button>
          <button
            class="ml"
            @click="closeRecoveryCodes"
          >
            {{ $t('userAuth.recoveryCodesSaved') }}
          </button>
        </div>
      </div>
    </div>

    <div
      v-if="showTOTP && TOTPSecret"
      class="modal"
      @click.self="showTOTP = isConfirmingTOTP"
    >
      <div
        class="p3"
        style="max-width: min(400px, 90vw)"
      >
        <p class="mt0">{{ $t('userAuth.totpSecret') }}</p>
        <div class="text-center">
          <canvas
            id="totp-qrcode"
            class="border-radius"
          ></canvas>
          <p
            class="muted-text"
            style="word-break: break-all"
          >
            {{ TOTPSecret }}
          </p>
        </div>
        <label for="totp-code">{{ $t('code') }}</label>
        <form
          class="flex-row group"
          @submit.prevent="confirmTOTP"
        >
          <input
            id="totp-code"
            type="text"
            v-model.trim="TOTPCode"
            autocomplete="one-time-code"
            inputmode="numeric"
            required
            @paste="confirmPastedTOTP"
          />
          <button
            type="submit"
            :class="isConfirmingTOTP ? 'spin' : ''"
            :disabled="isConfirmingTOTP || TOTPToken.length !== 6"
          >
            {{ $t('confirm') }}
          </button>
        </form>
        <button
          class="w mt2 fg"
          :disabled="isConfirmingTOTP"
          @click="showTOTP = false"
        >
          {{ $t('cancel') }}
        </button>
      </div>
    </div>
  </div>
</template>
