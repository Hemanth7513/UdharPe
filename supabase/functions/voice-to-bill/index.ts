import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.110.8"
import { getCorsHeaders } from "../_shared/cors.ts"

const GEMINI_API_KEY = Deno.env.get('GEMINI_API_KEY') || ''
const MAX_AUDIO_BASE64_BYTES = 2_800_000 // ~2 MB binary audio (~15s webm/mp4)
const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000
const RATE_LIMIT_MAX_REQUESTS = 20
const SUPPORTED_LANGUAGES = new Set(['en', 'te', 'hi', 'ta'])
const ALLOWED_MIME_TYPES = new Set(['audio/webm', 'audio/mp4', 'audio/ogg', 'audio/mpeg', 'audio/wav', 'audio/aac'])

// Lightweight per-isolate sliding window rate limit & working model cache
const userRequestTimestamps = new Map<string, number[]>()
let cachedWorkingModel: string | null = null

function isRateLimited(userId: string): boolean {
  const now = Date.now()
  const recent = (userRequestTimestamps.get(userId) || []).filter((ts) => now - ts < RATE_LIMIT_WINDOW_MS)
  if (recent.length >= RATE_LIMIT_MAX_REQUESTS) {
    userRequestTimestamps.set(userId, recent)
    return true
  }
  recent.push(now)
  userRequestTimestamps.set(userId, recent)
  return false
}

serve(async (req) => {
  const corsHeaders = getCorsHeaders(req)

  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  try {
    if (req.method !== 'POST') {
      return new Response(JSON.stringify({ error: 'Method not allowed' }), {
        status: 405,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    if (!GEMINI_API_KEY) {
      return new Response(JSON.stringify({
        error: 'Voice recognition service is not configured yet. Please use manual entry.',
      }), {
        status: 503,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    const authHeader = req.headers.get('Authorization') || ''
    if (!authHeader.startsWith('Bearer ')) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    const supabaseUser = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_ANON_KEY') ?? '',
      {
        global: { headers: { Authorization: authHeader } },
        auth: { autoRefreshToken: false, persistSession: false },
      }
    )

    const token = authHeader.replace('Bearer ', '')
    const [{ data: { user }, error: userErr }, body] = await Promise.all([
      supabaseUser.auth.getUser(token),
      req.json(),
    ])
    if (userErr || !user) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    const language = SUPPORTED_LANGUAGES.has(body.language) ? body.language : 'en'

    // Persistent 1-RPC rate limit (20 / 10min, 150 / 24h) with in-memory fallback
    let allowed = true
    try {
      const { data: rpcAllowed, error: rpcErr } = await supabaseUser.rpc('check_and_log_voice_usage', {
        p_language: language,
        p_max_10m: 20,
        p_max_day: 150,
      })
      if (!rpcErr && typeof rpcAllowed === 'boolean') {
        allowed = rpcAllowed
      } else {
        allowed = !isRateLimited(user.id)
      }
    } catch {
      allowed = !isRateLimited(user.id)
    }

    if (!allowed) {
      return new Response(JSON.stringify({
        error: 'Voice usage limit reached. Please wait a few minutes or use manual entry.',
      }), {
        status: 429,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    const audioBase64 = typeof body.audioBase64 === 'string' ? body.audioBase64 : ''
    const rawMime = typeof body.mimeType === 'string' ? body.mimeType.split(';')[0].trim().toLowerCase() : 'audio/webm'
    const mimeType = ALLOWED_MIME_TYPES.has(rawMime) ? rawMime : 'audio/webm'
    const customerNames = Array.isArray(body.customerNames)
      ? body.customerNames.slice(0, 80).map((n: unknown) => String(n)).join(', ')
      : ''
    const prevContext = body.context && typeof body.context === 'object' ? body.context : null

    if (!audioBase64) {
      return new Response(JSON.stringify({ error: 'Missing audio payload' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    if (audioBase64.length > MAX_AUDIO_BASE64_BYTES) {
      return new Response(JSON.stringify({
        error: 'Recording is too long. Please keep voice instructions under 15 seconds.',
      }), {
        status: 413,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    const contextHint = prevContext
      ? ` Prior partial context: ${JSON.stringify(prevContext)}. Merge new audio with it.`
      : ''

    const systemPrompt = `UdharPe Indian shop voice assistant (en/te/hi/ta + code-mixed). UI lang: ${language}. Customers: [${customerNames}].${contextHint}
Return JSON only: {"intent":"give_udhar"|"receive_jama"|"check_balance"|"unclear","status":"ready"|"needs_info"|"unclear","missing_field":"amount"|"customer_name"|"action"|null,"spoken_language":"en"|"te"|"hi"|"ta","transcript":"","follow_up_prompt":"","action":"give_udhar"|"receive_jama"|null,"customer_name":null,"amount":null,"note":null}
Rules:
- spoken_language: detect the primary language spoken by the user ("en", "te", "hi", or "ta").
- transcript: transcribe what the user said in the EXACT language/script they spoke (do NOT translate it to English).
- check_balance: user asks how much someone owes or total shop balance (status="ready").
- give_udhar/receive_jama: if BOTH action and positive amount are known (from audio or prior context), set status="ready". If only 1 piece is missing (e.g. amount or customer_name or action), set status="needs_info", missing_field, and a short natural follow_up_prompt in spoken_language.
- If silent/unintelligible, set intent="unclear", status="unclear", and short follow_up_prompt in spoken_language.`

    const requestBody = JSON.stringify({
      contents: [
        {
          parts: [
            { text: systemPrompt },
            { inlineData: { mimeType, data: audioBase64 } },
          ],
        },
      ],
      generationConfig: {
        responseMimeType: 'application/json',
        temperature: 0,
        maxOutputTokens: 160,
      },
    })

    const callGeminiModel = (modelName: string) =>
      fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: requestBody,
        }
      )

    const primaryModel = cachedWorkingModel || 'gemini-2.5-flash-lite'
    let geminiRes = await callGeminiModel(primaryModel)
    if (geminiRes.ok) {
      cachedWorkingModel = primaryModel
    }

    // Fail over across audio-capable Flash models on 404, 429, or 503 spikes
    if (geminiRes.status === 404 || geminiRes.status === 429 || geminiRes.status === 503) {
      const quickFallbacks = ['gemini-2.0-flash', 'gemini-2.5-flash', 'gemini-2.0-flash-lite', 'gemini-2.5-flash-lite']
        .filter((m) => m !== primaryModel)

      for (const fallbackModel of quickFallbacks) {
        const attempt = await callGeminiModel(fallbackModel)
        geminiRes = attempt
        if (attempt.ok) {
          cachedWorkingModel = fallbackModel
          break
        }
        if (attempt.status !== 404 && attempt.status !== 429 && attempt.status !== 503) {
          break
        }
      }

      if (geminiRes.status === 404) {
        const modelsRes = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(GEMINI_API_KEY)}`
        )
        if (modelsRes.ok) {
          const modelsJson = await modelsRes.json()
          const candidates = (modelsJson.models || [])
            .filter(
              (m: { name?: string; supportedGenerationMethods?: string[] }) => {
                const name = (m.name || '').toLowerCase()
                return (
                  name.includes('flash') &&
                  !name.includes('tts') &&
                  !name.includes('image') &&
                  !name.includes('embedding') &&
                  Array.isArray(m.supportedGenerationMethods) &&
                  m.supportedGenerationMethods.includes('generateContent')
                )
              }
            )
            .map((m: { name: string }) => m.name.replace(/^models\//, ''))

          for (const modelName of candidates.slice(0, 4)) {
            const attempt = await callGeminiModel(modelName)
            geminiRes = attempt
            if (attempt.ok) {
              cachedWorkingModel = modelName
              break
            }
            if (attempt.status !== 404 && attempt.status !== 400 && attempt.status !== 429 && attempt.status !== 503) {
              break
            }
          }
        }
      }
    }

    if (!geminiRes.ok) {
      const errText = await geminiRes.text()
      console.error('Gemini STT error:', geminiRes.status, errText)
      return new Response(JSON.stringify({
        error: `Voice service error (HTTP ${geminiRes.status}): ${errText.slice(0, 180)}`,
      }), {
        status: 502,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    const geminiData = await geminiRes.json()
    const rawText = geminiData?.candidates?.[0]?.content?.parts?.[0]?.text || '{}'
    let parsed: Record<string, unknown>
    try {
      parsed = JSON.parse(rawText)
    } catch {
      parsed = {
        status: 'unclear',
        transcript: '',
        clarification_prompt: '',
        action: null,
        customer_name: null,
        amount: null,
        note: null,
        confidence: 0,
      }
    }

    const intent =
      parsed.intent === 'give_udhar' ||
      parsed.intent === 'receive_jama' ||
      parsed.intent === 'check_balance'
        ? parsed.intent
        : 'unclear'

    const status =
      parsed.status === 'ready' || parsed.status === 'needs_info'
        ? parsed.status
        : 'unclear'

    const action =
      parsed.action === 'give_udhar' || parsed.action === 'receive_jama'
        ? parsed.action
        : intent === 'give_udhar' || intent === 'receive_jama'
          ? intent
          : null

    const spokenLanguage =
      typeof parsed.spoken_language === 'string' && SUPPORTED_LANGUAGES.has(parsed.spoken_language)
        ? parsed.spoken_language
        : language

    return new Response(JSON.stringify({
      intent,
      status,
      spoken_language: spokenLanguage,
      missing_field: typeof parsed.missing_field === 'string' ? parsed.missing_field : null,
      transcript: typeof parsed.transcript === 'string' ? parsed.transcript : '',
      follow_up_prompt: typeof parsed.follow_up_prompt === 'string' ? parsed.follow_up_prompt : '',
      action,
      customer_name: typeof parsed.customer_name === 'string' ? parsed.customer_name : null,
      amount: typeof parsed.amount === 'number' && parsed.amount > 0 ? Math.round(parsed.amount * 100) / 100 : null,
      note: typeof parsed.note === 'string' ? parsed.note : null,
    }), {
      status: 200,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  } catch (err) {
    return new Response(JSON.stringify({ error: (err as Error).message || 'Voice processing failed' }), {
      status: 400,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }
})
