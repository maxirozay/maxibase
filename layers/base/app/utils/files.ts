export type UploadOptions = {
  path: string
  isPrivate?: boolean
  maxAge?: number // seconds the browser and CDN may cache the file, 0 disables caching
  onProgress?: (progress: number) => void
}

// onProgress gets the percentage uploaded
export async function uploadFiles(
  files: File[],
  { path, isPrivate = true, maxAge, onProgress }: UploadOptions,
) {
  let totalSize = files.reduce((sum, f) => sum + f.size, 0)

  onProgress?.(1)
  const presigned =
    useRuntimeConfig().public.files.presign &&
    (await uploadPresigned(files, totalSize, path, isPrivate, onProgress, maxAge))
  if (presigned) {
    onProgress?.(100)
    return presigned
  }

  let urls: string[] = []
  if (totalSize <= getChunkSize()) {
    const formData = new FormData()
    files.forEach((file) => formData.append('file', file))
    formData.append('path', path)
    formData.append('isPrivate', String(isPrivate))
    if (maxAge !== undefined) formData.append('maxAge', String(maxAge))
    urls = await postFiles(formData)
  } else {
    let uploadedSize = 0
    for (const file of files) {
      if (file.size <= getChunkSize()) {
        const formData = new FormData()
        formData.append('file', file)
        formData.append('path', path)
        formData.append('isPrivate', String(isPrivate))
        if (maxAge !== undefined) formData.append('maxAge', String(maxAge))
        urls.push(...(await postFiles(formData)))
        uploadedSize += file.size
        const progress = (uploadedSize / totalSize) * 100
        onProgress?.(Math.round(progress))
      } else {
        const onChunkProgress = (chunkUploaded: number) => {
          uploadedSize += chunkUploaded
          const progress = (uploadedSize / totalSize) * 100
          onProgress?.(Math.round(progress))
        }
        const url = await uploadInChunks(file, {
          path,
          isPrivate,
          maxAge,
          onProgress: onChunkProgress,
        })
        if (url) urls.push(url)
      }
    }
  }
  onProgress?.(100)
  return urls
}

type PresignedUpload = { uploadUrl: string; headers: Record<string, string>; url: string }

async function uploadPresigned(
  files: File[],
  totalSize: number,
  path: string,
  isPrivate: boolean,
  onProgress?: (progress: number) => void,
  maxAge?: number,
) {
  const uploads = await $fetch<PresignedUpload[] | null>('/api/files/presign', {
    method: 'POST',
    body: {
      files: files.map(({ name, type, size }) => ({ name, type, size })),
      path,
      isPrivate,
      maxAge,
    },
  })
  if (!uploads) return null

  const loaded = files.map(() => 0)
  await Promise.all(
    uploads.map((upload, i) =>
      putFile(files[i]!, upload, (bytes) => {
        loaded[i] = bytes
        const sum = loaded.reduce((a, b) => a + b, 0)
        onProgress?.(Math.round((sum / (totalSize || 1)) * 100))
      }),
    ),
  )
  return uploads.map((upload) => upload.url)
}

// XHR because fetch can't report upload progress
function putFile(
  file: File,
  { uploadUrl, headers }: PresignedUpload,
  onLoaded: (bytes: number) => void,
) {
  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('PUT', uploadUrl)
    for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value)
    xhr.upload.onprogress = (event) => onLoaded(event.loaded)
    xhr.onload = () =>
      xhr.status >= 200 && xhr.status < 300
        ? resolve()
        : reject(new Error(`Upload of ${file.name} failed (${xhr.status})`))
    xhr.onerror = () => reject(new Error(`Upload of ${file.name} failed`))
    xhr.send(file)
  })
}

async function postFiles(body: FormData): Promise<string[]> {
  const urls = await $fetch('/api/files', { method: 'POST', body })
  return urls.filter((url): url is string => !!url)
}

// onProgress gets the bytes each chunk added
export async function uploadInChunks(
  file: File,
  { path, isPrivate = true, maxAge, onProgress }: UploadOptions,
) {
  let uploadId
  let parts: any[] = []
  const chunkSize = getChunkSize()
  const totalChunks = Math.ceil(file.size / chunkSize)
  let result: any

  for (let i = 0; i < totalChunks; i++) {
    const start = i * chunkSize
    const formData = new FormData()
    formData.append('chunk', file.slice(start, start + chunkSize))
    formData.append('type', file.type)
    formData.append('uploadId', uploadId || '')
    formData.append('parts', JSON.stringify(parts))
    formData.append('chunkIndex', String(i))
    formData.append('totalChunks', String(totalChunks))
    formData.append('filename', file.name)
    formData.append('path', path)
    formData.append('isPrivate', String(isPrivate))
    if (maxAge !== undefined) formData.append('maxAge', String(maxAge))

    result = await $fetch('/api/files/chunk', { method: 'POST', body: formData })
    if (i + 1 < totalChunks) {
      uploadId = result.uploadId
      parts = result.parts
    }
    onProgress?.(Math.min(chunkSize, file.size - start)) // bytes added by this chunk
  }

  return result
}

export function getChunkSize() {
  const config = useRuntimeConfig()
  return (Number(config.public.files.chunkSize) || 1) * 1024 * 1024 // 1MB
}

export function deleteFiles(path: string, { isPrivate }: { isPrivate?: boolean } = {}) {
  return $fetch('/api/files', {
    method: 'DELETE',
    body: { path, isPrivate },
  })
}
