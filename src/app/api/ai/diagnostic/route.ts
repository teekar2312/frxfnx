import { NextRequest, NextResponse } from 'next/server'
import { getConfig } from '@/lib/config/env'

// GET /api/ai/diagnostic?type=ollama&endpoint=http://127.0.0.1:11434
// Diagnostic endpoint untuk troubleshoot Local AI connection
// Cek: Ollama running? Model tersedia? Endpoint benar?

export async function GET(req: NextRequest) {
  const url = new URL(req.url)
  const type = url.searchParams.get('type') ?? 'ollama'
  const endpoint = url.searchParams.get('endpoint') ?? 'http://127.0.0.1:11434'
  const model = url.searchParams.get('model') ?? 'llama3.1:8b'

  const config = getConfig()
  const results: {
    step: string
    status: 'ok' | 'fail' | 'warn'
    message: string
    details?: any
  }[] = []

  // Step 1: Cek apakah endpoint reachable
  results.push({
    step: '1. Endpoint Reachable',
    status: 'pending',
    message: `Testing ${endpoint}...`,
  })

  try {
    let healthUrl = ''
    if (type === 'ollama') {
      healthUrl = endpoint.replace(/\/api\/generate$/, '').replace(/\/$/, '') + '/api/tags'
    } else if (type === 'lmstudio' || type === 'vllm') {
      healthUrl = endpoint.replace(/\/v1\/.*$/, '/v1').replace(/\/$/, '') + '/models'
    } else if (type === 'llamacpp') {
      healthUrl = endpoint.replace(/\/completion$/, '/health')
    } else {
      healthUrl = endpoint
    }

    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 5000)
    const res = await fetch(healthUrl, { signal: controller.signal })
    clearTimeout(timeout)

    if (res.ok) {
      results[0] = {
        step: '1. Endpoint Reachable',
        status: 'ok',
        message: `${type} endpoint reachable di ${healthUrl}`,
      }
    } else {
      results[0] = {
        step: '1. Endpoint Reachable',
        status: 'fail',
        message: `Endpoint return HTTP ${res.status}`,
        details: await res.text().catch(() => 'no body'),
      }
    }
  } catch (e: any) {
    const errMsg = e?.message ?? String(e)
    const isRefused = errMsg.includes('ECONNREFUSED') || errMsg.includes('fetch failed') || errMsg.includes('aborted')
    results[0] = {
      step: '1. Endpoint Reachable',
      status: 'fail',
      message: isRefused
        ? `${type} TIDAK running di ${endpoint}. Pastikan service sudah di-start.`
        : `Error: ${errMsg}`,
      details: {
        hint: type === 'ollama'
          ? "Jalankan: ollama serve (di terminal Windows)"
          : type === 'lmstudio'
          ? "Buka LM Studio > Aktifkan 'Local Server' > Start Server"
          : type === 'vllm'
          ? "Jalankan: vllm serve --model <path> (di terminal)"
          : type === 'llamacpp'
          ? "Jalankan: ./server -m model.gguf (di terminal)"
          : "Pastikan service running di endpoint yang benar",
      },
    }
    // Skip remaining checks if endpoint unreachable
    results.push({
      step: '2. Model Available',
      status: 'fail',
      message: 'Skipped — endpoint tidak reachable',
    })
    results.push({
      step: '3. Test Chat',
      status: 'fail',
      message: 'Skipped — endpoint tidak reachable',
    })
    return NextResponse.json({ ok: false, results, type, endpoint, model })
  }

  // Step 2: Cek apakah model tersedia
  if (type === 'ollama') {
    try {
      const tagsUrl = endpoint.replace(/\/api\/generate$/, '').replace(/\/$/, '') + '/api/tags'
      const res = await fetch(tagsUrl, { signal: AbortSignal.timeout(5000) })
      if (res.ok) {
        const data = await res.json()
        const models = (data.models ?? []).map((m: any) => m.name)
        const modelExists = models.some((m: string) => m === model || m.startsWith(model.split(':')[0]))
        if (modelExists) {
          results.push({
            step: '2. Model Available',
            status: 'ok',
            message: `Model '${model}' tersedia di Ollama`,
            details: { availableModels: models },
          })
        } else {
          results.push({
            step: '2. Model Available',
            status: 'fail',
            message: `Model '${model}' BELUM di-pull. Jalankan: ollama pull ${model}`,
            details: { availableModels: models, hint: `ollama pull ${model}` },
          })
        }
      } else {
        results.push({
          step: '2. Model Available',
          status: 'warn',
          message: 'Tidak bisa cek model list, tapi endpoint reachable',
        })
      }
    } catch {
      results.push({
        step: '2. Model Available',
        status: 'warn',
        message: 'Gagal cek model list',
      })
    }
  } else {
    results.push({
      step: '2. Model Available',
      status: 'ok',
      message: `Model check skipped untuk ${type} (asumsi model sudah loaded)`,
    })
  }

  // Step 3: Test chat completion
  try {
    let chatUrl = endpoint
    let chatBody: any
    if (type === 'ollama' || type === 'custom' || endpoint.includes('/api/generate')) {
      chatUrl = endpoint.includes('/api/generate') ? endpoint : endpoint.replace(/\/$/, '') + '/api/generate'
      chatBody = {
        model,
        prompt: 'Test: respond OK',
        stream: false,
        options: { num_predict: 10 },
      }
    } else if (type === 'llamacpp' || endpoint.includes('/completion')) {
      chatUrl = endpoint
      chatBody = { prompt: 'Test: respond OK', n_predict: 10 }
    } else {
      // LM Studio / vLLM (OpenAI-compatible)
      chatUrl = endpoint.includes('/chat/completions') ? endpoint : endpoint.replace(/\/$/, '') + '/chat/completions'
      chatBody = {
        model,
        messages: [{ role: 'user', content: 'Test: respond OK' }],
        max_tokens: 10,
      }
    }

    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 30000)
    const t0 = Date.now()
    const res = await fetch(chatUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(chatBody),
      signal: controller.signal,
    })
    clearTimeout(timeout)
    const latencyMs = Date.now() - t0

    if (res.ok) {
      const data = await res.json()
      const response = data.response ?? data.choices?.[0]?.message?.content ?? data.content ?? ''
      results.push({
        step: '3. Test Chat',
        status: 'ok',
        message: `Chat berhasil! Latency: ${latencyMs}ms. Response: "${response.slice(0, 50)}"`,
        details: { latencyMs, response: response.slice(0, 100) },
      })
    } else {
      const err = await res.text()
      results.push({
        step: '3. Test Chat',
        status: 'fail',
        message: `Chat gagal: HTTP ${res.status}`,
        details: { error: err.slice(0, 300) },
      })
    }
  } catch (e: any) {
    results.push({
      step: '3. Test Chat',
      status: 'fail',
      message: `Chat error: ${e?.message ?? e}`,
    })
  }

  const allOk = results.every((r) => r.status === 'ok' || r.status === 'warn')
  return NextResponse.json({ ok: allOk, results, type, endpoint, model })
}
