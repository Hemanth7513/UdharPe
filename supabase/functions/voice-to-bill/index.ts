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
    const { data: { user }, error: userErr } = await supabaseUser.auth.getUser(token)
    if (userErr || !user) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    // Persistent DB rate limit when voice_usage_logs exists, with in-memory fallback
    let dbRateLimited = false
    try {
      const windowStart = new Date(Date.now() - RATE_LIMIT_WINDOW_MS).toISOString()
      const { count, error: countErr } = await supabaseUser
        .from('voice_usage_logs')
        .select('id', { count: 'exact', head: true })
        .eq('user_id', user.id)
        .gte('created_at', windowStart)
      if (!countErr && typeof count === 'number' && count >= RATE_LIMIT_MAX_REQUESTS) {
        dbRateLimited = true
      }
    } catch {
      // Table may not be migrated yet; fall through to in-memory check
    }

    if (dbRateLimited || isRateLimited(user.id)) {
      return new Response(JSON.stringify({
        error: 'Too many voice requests. Please wait a few minutes or use manual entry.',
      }), {
        status: 429,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    const body = await req.json()
    const audioBase64 = typeof body.audioBase64 === 'string' ? body.audioBase64 : ''
    const rawMime = typeof body.mimeType === 'string' ? body.mimeType.split(';')[0].trim().toLowerCase() : 'audio/webm'
    const mimeType = ALLOWED_MIME_TYPES.has(rawMime) ? rawMime : 'audio/webm'
    const language = SUPPORTED_LANGUAGES.has(body.language) ? body.language : 'en'
    const customerNames = Array.isArray(body.customerNames)
      ? body.customerNames.slice(0, 200).map((n: unknown) => String(n)).join(', ')
      : ''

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

    const systemPrompt = `You are a multilingual Indian shopkeeper ledger assistant for UdharPe.
The merchant speaks in English, Telugu, Hindi, or Tamil (often code-mixed with English numbers or words like "udhar", "credit", "baaki", "jama", "payment", "received", "raayi", "kattu", "ledu", "vasool").
Preferred UI language: ${language}.
Known customer names for this shop: [${customerNames}].

Extract the intended ledger transaction from the audio.
Return ONLY valid JSON with these exact keys:
{
  "status": "ready" | "unclear",
  "transcript": "brief transcript of what you heard",
  "clarification_prompt": "if unclear, a short polite request to repeat in language '${language}', else empty string",
  "action": "give_udhar" | "receive_jama" | null,
  "customer_name": "matched or spoken customer name, or null",
  "amount": number or null,
  "note": "short optional item/note, or null",
  "confidence": number between 0 and 1
}

Rules:
- If the audio is silent, noisy, missing a clear positive amount, or missing whether it is credit (udhar) or payment (jama), set "status": "unclear" and provide "clarification_prompt" in '${language}'.
- "give_udhar" means credit given / sale on credit / customer owes money.
- "receive_jama" means payment received / cash or UPI collected from customer.
- Match "customer_name" to the closest known customer name when clearly similar; otherwise return the spoken name.`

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
        temperature: 0.1,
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

    const primaryModel = cachedWorkingModel || 'gemini-2.0-flash'
    let geminiRes = await callGeminiModel(primaryModel)
    if (geminiRes.ok) {
      cachedWorkingModel = primaryModel
    }

    // If model name 404s on this API key/tier, discover available audio-capable Flash models dynamically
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

        const preferredOrder = [
          'gemini-2.0-flash',
          'gemini-2.5-flash-lite',
          'gemini-2.0-flash-lite',
          'gemini-flash-latest',
          'gemini-2.5-flash',
        ]
        const sorted = [
          ...preferredOrder.filter((p) => candidates.includes(p)),
          ...candidates.filter((c: string) => !preferredOrder.includes(c)),
        ]

        for (const modelName of sorted.slice(0, 4)) {
          const attempt = await callGeminiModel(modelName)
          geminiRes = attempt
          if (attempt.ok) {
            cachedWorkingModel = modelName
            break
          }
          if (attempt.status !== 404 && attempt.status !== 400) {
            break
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

    const finalStatus = parsed.status === 'ready' ? 'ready' : 'unclear'

    // Best-effort persistent usage log (non-blocking)
    supabaseUser.from('voice_usage_logs').insert([{
      user_id: user.id,
      language,
      status: finalStatus,
    }]).then(() => {}, () => {})

    return new Response(JSON.stringify({
      status: finalStatus,
      transcript: typeof parsed.transcript === 'string' ? parsed.transcript : '',
      clarification_prompt: typeof parsed.clarification_prompt === 'string' ? parsed.clarification_prompt : '',
      action: parsed.action === 'give_udhar' || parsed.action === 'receive_jama' ? parsed.action : null,
      customer_name: typeof parsed.customer_name === 'string' ? parsed.customer_name : null,
      amount: typeof parsed.amount === 'number' && parsed.amount > 0 ? Math.round(parsed.amount * 100) / 100 : null,
      note: typeof parsed.note === 'string' ? parsed.note : null,
      confidence: typeof parsed.confidence === 'number' ? parsed.confidence : 0,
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
