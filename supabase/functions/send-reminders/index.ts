import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.110.8"
import { getCorsHeaders } from "../_shared/cors.ts"
import { timingSafeEqual } from "../_shared/security.ts"
import { renderPendingBillEmail } from "../_shared/email-templates.ts"

const RESEND_API_KEY = Deno.env.get('RESEND_API_KEY')
const FROM_EMAIL = Deno.env.get('RESEND_FROM_EMAIL') || 'UdharPe Reminders <onboarding@resend.dev>'
const CRON_SECRET = Deno.env.get('CRON_SECRET') || ''

serve(async (req) => {
  const corsHeaders = getCorsHeaders(req)

  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  try {
    if (req.method !== 'POST') {
      throw new Error('Method not allowed')
    }

    if (!CRON_SECRET) {
      console.error('CRON_SECRET is not configured')
      return new Response(JSON.stringify({ error: 'Reminders not configured' }), {
        status: 503,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    const authHeader = req.headers.get('Authorization') || ''
    const provided = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : ''
    if (!provided || !timingSafeEqual(provided, CRON_SECRET)) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    const supabaseClient = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
      { auth: { autoRefreshToken: false, persistSession: false } }
    )

    const today = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date())
    const { data: overdueBills, error: billsError } = await supabaseClient
      .from('bills')
      .select(`
        id,
        amount,
        remaining_amount,
        bill_no,
        due_date,
        business_id,
        customers ( id, name, email, archived_at, reminder_opt_out, reminder_paused_until, total_outstanding )
      `)
      .in('status', ['pending', 'partial'])
      .lt('due_date', today)
      .gt('remaining_amount', 0)

    if (billsError) throw billsError

    if (!overdueBills || overdueBills.length === 0) {
      return new Response(JSON.stringify({ message: 'No overdue bills found.' }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 200,
      })
    }

    const groups = new Map<string, {
      business_id: string
      customer: { id: string; name: string; email: string }
      bills: Array<{ id: string; bill_no: string | null; due_date: string; remaining_amount: number }>
      totalRemaining: number
    }>()

    for (const bill of overdueBills) {
      const cust = bill.customers
      if (!cust || !cust.email) continue
      if (cust.archived_at) continue
      if (cust.reminder_opt_out) continue
      if (cust.reminder_paused_until && cust.reminder_paused_until >= today) continue
      if (Number(cust.total_outstanding) <= 0 || Number(bill.remaining_amount) <= 0) continue

      const key = `${bill.business_id}:${cust.id}`
      const existing = groups.get(key) || {
        business_id: bill.business_id,
        customer: { id: cust.id, name: cust.name, email: cust.email },
        bills: [],
        totalRemaining: 0,
      }
      existing.bills.push({
        id: bill.id,
        bill_no: bill.bill_no,
        due_date: bill.due_date,
        remaining_amount: Number(bill.remaining_amount),
      })
      existing.totalRemaining += Number(bill.remaining_amount)
      groups.set(key, existing)
    }

    const businessIds = [...new Set([...groups.values()].map((g) => g.business_id))]
    let firmMap = new Map<string, string>()
    if (businessIds.length > 0) {
      const { data: profiles } = await supabaseClient
        .from('profiles')
        .select('id, firm_name')
        .in('id', businessIds)
      firmMap = new Map((profiles || []).map((p) => [p.id, p.firm_name]))
    }

    const { data: sentToday } = await supabaseClient
      .from('reminder_delivery_logs')
      .select('business_id, customer_id')
      .eq('channel', 'email')
      .eq('sent_on_date', today)
      .eq('status', 'sent')

    const alreadySentKeys = new Set((sentToday || []).map((r) => `${r.business_id}:${r.customer_id}`))

    let sentCount = 0
    let attemptedCount = 0

    for (const [key, group] of groups.entries()) {
      if (alreadySentKeys.has(key) || group.totalRemaining <= 0) continue

      const billIds = group.bills.map((b) => b.id)

      // Claim delivery slot BEFORE sending so concurrent cron runs never double-send.
      // If a previous attempt today ended in 'failed', atomically reclaim it for retry.
      let claimed = false
      const { error: claimErr } = await supabaseClient
        .from('reminder_delivery_logs')
        .insert({
          business_id: group.business_id,
          customer_id: group.customer.id,
          channel: 'email',
          bill_ids: billIds,
          total_amount: group.totalRemaining,
          status: 'sending',
          sent_on_date: today,
        })

      if (!claimErr) {
        claimed = true
      } else if (claimErr.code === '23505') {
        const staleCutoff = new Date(Date.now() - 15 * 60 * 1000).toISOString()
        const { data: reclaimedRow, error: reclaimErr } = await supabaseClient
          .from('reminder_delivery_logs')
          .update({
            status: 'sending',
            bill_ids: billIds,
            total_amount: group.totalRemaining,
            error_message: null,
          })
          .eq('business_id', group.business_id)
          .eq('customer_id', group.customer.id)
          .eq('channel', 'email')
          .eq('sent_on_date', today)
          .or(`status.eq.failed,and(status.eq.sending,created_at.lt.${staleCutoff})`)
          .select('id')
          .maybeSingle()

        if (!reclaimErr && reclaimedRow?.id) {
          claimed = true
        }
      }

      if (!claimed) {
        // Another worker already claimed ('sending') or already delivered ('sent'); skip safely
        continue
      }

      attemptedCount += 1

      const firmName = firmMap.get(group.business_id) || 'A Business'
      const amountFormatted = group.totalRemaining.toLocaleString('en-IN')
      const breakdown = group.bills
        .map((b) => `${b.bill_no || 'Bill'} (due ${b.due_date}): ₹${b.remaining_amount.toLocaleString('en-IN')}`)
        .join(' | ')

      const rendered = renderPendingBillEmail({
        customerName: group.customer.name,
        firmName,
        amountFormatted,
        billNo: group.bills.length === 1 ? (group.bills[0].bill_no || undefined) : `${group.bills.length} overdue bills (${breakdown})`,
        dueDate: group.bills.length === 1 ? group.bills[0].due_date : undefined,
      })

      let status: 'sent' | 'failed' = 'failed'
      let errorMessage: string | null = null

      try {
        const res = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${RESEND_API_KEY}`,
            'Idempotency-Key': `reminder:${group.business_id}:${group.customer.id}:${today}`,
          },
          body: JSON.stringify({
            from: FROM_EMAIL,
            to: group.customer.email,
            subject: rendered.subject,
            html: rendered.html,
          }),
        })
        if (res.ok) {
          status = 'sent'
          sentCount += 1
        } else {
          errorMessage = `HTTP ${res.status}`
        }
      } catch (err) {
        errorMessage = (err as Error).message
      }

      await supabaseClient
        .from('reminder_delivery_logs')
        .upsert({
          business_id: group.business_id,
          customer_id: group.customer.id,
          channel: 'email',
          bill_ids: group.bills.map((b) => b.id),
          total_amount: group.totalRemaining,
          status,
          sent_on_date: today,
          error_message: errorMessage,
        }, { onConflict: 'business_id,customer_id,channel,sent_on_date' })
    }

    return new Response(JSON.stringify({
      message: `Successfully sent ${sentCount} grouped reminder(s) out of ${attemptedCount} eligible customer(s).`,
    }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status: 200,
    })
  } catch (error) {
    return new Response(JSON.stringify({ error: (error as Error).message }), {
      headers: { ...getCorsHeaders(req), 'Content-Type': 'application/json' },
      status: 400,
    })
  }
})
