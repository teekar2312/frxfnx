// FINEX Forex Trading Platform — Node Bridge v3.0 (Non-Trading Features)
//
// Port 3005 — non-trading features (alerts, drawings, copytrade, journal, news)
// Port 3004 — Python bridge (real MT5 connection)
//
// Frontend connect ke:
//   - Port 3004 (Python bridge) untuk: mt5:status, price:tick, positions, trade:open/close, pending
//   - Port 3005 (Node bridge) untuk: alerts, drawings, copytrade, journal, news, autotrade

import { createServer } from 'http'
import { Server } from 'socket.io'

const PORT = 3005

// ============================================================
// NON-TRADING STATE (in-memory, tidak ada mock trading)
// ============================================================

// Alerts
const alertRules: any[] = [
  { id: 'ar1', type: 'daily_stop', condition: { pct: 3 }, message: 'Daily stop 3% tercapai', severity: 'critical', enabled: true, triggerCount: 0 },
  { id: 'ar2', type: 'margin_low', condition: { pct: 50 }, message: 'Margin level < 50%', severity: 'critical', enabled: true, triggerCount: 0 },
  { id: 'ar3', type: 'spread_wide', condition: { pips: 5 }, message: 'Spread melebar > 5 pips pada {symbol}', severity: 'warn', enabled: true, triggerCount: 0 },
]
const alertEvents: any[] = []

// Drawings
const drawings: any[] = []

// Copy trade
const copySubs: any[] = []

// Journal entries
const journal: any[] = []

// Accounts (simulasi switch — real MT5 connection di Python bridge)
const accounts = [
  { id: 'acc_demo', label: 'FINEX Demo', login: '12345', server: 'FINEX-Demo', broker: 'FINEX Indonesia', accountType: 'demo', isDefault: true, isActive: true },
  { id: 'acc_live', label: 'FINEX Live', login: '67890', server: 'FINEX-Live', broker: 'FINEX Indonesia', accountType: 'live', isDefault: false, isActive: true },
]

// Auto-trade rules
const autoTradeRules: any[] = [
  { id: 'ar_pre_news', name: 'Pre-News Flatten', enabled: false, type: 'pre_news_flatten', minutesBefore: 2, impactFilter: 'high', countryFilter: 'USD', flattenAction: 'close_all' },
  { id: 'ar_daily_loss', name: 'Max Daily Loss 3%', enabled: true, type: 'max_daily_loss', flattenAction: 'close_all' },
]

// News (mock events — real news dari Tiingo API via Next.js)
const NEWS: any[] = [
  { id: 'n1', title: 'CPI m/m (US)', country: 'US', currency: 'USD', impact: 'high', eventTime: new Date(Date.now() + 3600 * 1000).toISOString(), previous: 2.4, forecast: 2.4, source: 'tiingo' },
  { id: 'n2', title: 'Non-Farm Payroll', country: 'US', currency: 'USD', impact: 'high', eventTime: new Date(Date.now() + 7200 * 1000).toISOString(), previous: 227, forecast: 200, source: 'tiingo' },
  { id: 'n3', title: 'Unemployment Rate', country: 'US', currency: 'USD', impact: 'high', eventTime: new Date(Date.now() + 14400 * 1000).toISOString(), previous: 4.1, forecast: 4.1, source: 'tiingo' },
  { id: 'n4', title: 'GDP q/q', country: 'US', currency: 'USD', impact: 'high', eventTime: new Date(Date.now() + 21600 * 1000).toISOString(), previous: 3.0, forecast: 2.8, source: 'tiingo' },
]

// ============================================================
// ALERTS ENGINE (non-trading, in-memory)
// ============================================================

function evaluateAlerts(mt5Status: any) {
  for (const rule of alertRules) {
    if (!rule.enabled) continue
    let triggered = false
    if (rule.type === 'margin_low' && mt5Status.marginLevel > 0 && mt5Status.marginLevel < (rule.condition.pct ?? 50)) {
      triggered = true
    }
    if (rule.type === 'daily_stop' && mt5Status.balance > 0) {
      // Simplified — real daily stop need sessionStartBalance tracking
    }
    if (triggered) {
      if (rule.lastTriggeredAt && Date.now() - new Date(rule.lastTriggeredAt).getTime() < 60000) continue
      rule.triggerCount++
      rule.lastTriggeredAt = new Date().toISOString()
      const ev = {
        id: 'alert_' + Math.random().toString(36).slice(2),
        ruleId: rule.id, type: rule.type, message: rule.message,
        severity: rule.severity, timestamp: new Date().toISOString(), acknowledged: false,
      }
      alertEvents.unshift(ev)
      if (alertEvents.length > 100) alertEvents.length = 100
      io.emit('alert:event', ev)
      console.log(`[alert] ${rule.message}`)
    }
  }
  io.emit('alerts:list', alertEvents.slice(0, 30))
}

// ============================================================
// SOCKET.IO SERVER
// ============================================================

const httpServer = createServer()
const io = new Server(httpServer, {
  path: '/socket.io/',
  cors: { origin: '*', methods: ['GET', 'POST'] },
  pingTimeout: 60000,
  pingInterval: 25000,
})

function logEvent(level: string, source: string, message: string, details?: any) {
  console.log(`[${level}] [${source}] ${message}`)
  io.emit('log', { id: Math.random().toString(36).slice(2), level, source, message, details, timestamp: new Date().toISOString() })
}

io.on('connection', (socket) => {
  console.log(`[WS] Client connected: ${socket.id}`)

  // Kirim state awal (non-trading)
  socket.emit('news:snapshot', NEWS)
  socket.emit('alerts:rules', alertRules)
  socket.emit('alerts:list', alertEvents.slice(0, 30))
  socket.emit('autotrade:rules', autoTradeRules)
  socket.emit('accounts:list', accounts)
  socket.emit('drawings:list', drawings)
  socket.emit('copytrade:list', copySubs)

  // --- Trading commands: FORWARD ke Python bridge via event relay ---
  // Python bridge handle semua trading (real MT5)
  // Node bridge hanya relay result kembali ke client
  // (Python bridge emit langsung ke client via Socket.IO)

  // MT5 control — Python bridge handle langsung
  socket.on('mt5:launch', (payload: any) => {
    logEvent('info', 'mt5', 'Launch request — Python bridge handles')
    // Python bridge akan emit mt5:status + mt5:launch:result
  })
  socket.on('mt5:disconnect', () => {
    logEvent('warn', 'mt5', 'Disconnect request — Python bridge handles')
  })

  // Trade — Python bridge handle langsung
  // (Python bridge akan emit trade:open:result, positions:update, mt5:status)
  socket.on('trade:open', (p: any) => logEvent('debug', 'trading', `Trade open request: ${p.side} ${p.lots} ${p.symbol}`))
  socket.on('trade:close', (p: any) => logEvent('debug', 'trading', `Trade close request: #${p.ticket}`))
  socket.on('trade:modify', (p: any) => logEvent('debug', 'trading', `Trade modify: #${p.ticket}`))
  socket.on('trade:flatten', () => logEvent('debug', 'trading', 'Flatten all request'))
  socket.on('pending:place', (p: any) => logEvent('debug', 'trading', `Pending place: ${p.orderType} ${p.symbol}`))
  socket.on('pending:cancel', (p: any) => logEvent('debug', 'trading', `Pending cancel: #${p.ticket}`))

  // Trading session — update local + forward ke Python
  socket.on('trading:session:set', (data: { session: string }) => {
    logEvent('info', 'scheduler', `Session: ${data.session}`)
    // Python bridge juga menerima event ini (jika connect ke Socket.IO)
  })

  // --- Non-trading: handle locally ---

  // News
  socket.on('news:analyze', ({ id }: { id: string }) => {
    const ev = NEWS.find((n) => n.id === id)
    if (!ev) return socket.emit('news:analyze:result', { ok: false, msg: 'Not found' })
    if (ev.actual === undefined && ev.forecast !== undefined) {
      ev.actual = +(ev.forecast + (Math.random() - 0.5) * 0.6).toFixed(2)
    }
    const deviation = ev.forecast !== 0 ? +(((ev.actual - ev.forecast) / Math.abs(ev.forecast)) * 100).toFixed(2) : 0
    const directionUsd = ev.actual > ev.forecast ? (ev.title.toLowerCase().includes('unemployment') ? 'down' : 'up') : (ev.title.toLowerCase().includes('unemployment') ? 'up' : 'down')
    const invert = (d: string) => d === 'up' ? 'down' : d === 'down' ? 'up' : 'neutral'
    socket.emit('news:analyze:result', {
      ok: true, event: ev,
      analysis: { ready: true, deviation, directionUsd, directionXau: invert(directionUsd), directionEur: invert(directionUsd), directionGbp: invert(directionUsd), directionJpy: directionUsd },
    })
    io.emit('news:update', ev)
  })
  socket.on('news:add', (ev: any) => {
    ev.id = ev.id || 'manual_' + Math.random().toString(36).slice(2)
    ev.source = 'manual'
    NEWS.unshift(ev)
    io.emit('news:update', ev)
  })

  // Alerts
  socket.on('alerts:rules:set', (rules: any[]) => { alertRules.length = 0; alertRules.push(...rules); io.emit('alerts:rules', alertRules) })
  socket.on('alert:ack', ({ id }: { id: string }) => { const ev = alertEvents.find((e) => e.id === id); if (ev) ev.acknowledged = true; io.emit('alerts:list', alertEvents.slice(0, 30)) })
  socket.on('alert:add', (rule: any) => { rule.id = rule.id || 'rule_' + Math.random().toString(36).slice(2); alertRules.push(rule); io.emit('alerts:rules', alertRules) })
  socket.on('alert:delete', ({ id }: { id: string }) => { const idx = alertRules.findIndex((r) => r.id === id); if (idx >= 0) alertRules.splice(idx, 1); io.emit('alerts:rules', alertRules) })

  // Auto-trade rules
  socket.on('autotrade:rules:set', (rules: any[]) => { autoTradeRules.length = 0; autoTradeRules.push(...rules); io.emit('autotrade:rules', autoTradeRules) })

  // Accounts
  socket.on('accounts:switch', ({ id }: { id: string }) => { const acc = accounts.find((a) => a.id === id); if (acc) logEvent('info', 'mt5', `Switch to ${acc.label}`) })
  socket.on('accounts:add', (acc: any) => { acc.id = acc.id || 'acc_' + Math.random().toString(36).slice(2); accounts.push(acc); io.emit('accounts:list', accounts) })
  socket.on('accounts:delete', ({ id }: { id: string }) => { const idx = accounts.findIndex((a) => a.id === id); if (idx >= 0) accounts.splice(idx, 1); io.emit('accounts:list', accounts) })

  // Drawings
  socket.on('drawing:add', (d: any) => { d.id = d.id || 'draw_' + Math.random().toString(36).slice(2); d.createdAt = new Date().toISOString(); drawings.push(d); io.emit('drawings:list', drawings) })
  socket.on('drawing:update', (d: any) => { const idx = drawings.findIndex((x) => x.id === d.id); if (idx >= 0) drawings[idx] = d; io.emit('drawings:list', drawings) })
  socket.on('drawing:delete', ({ id }: { id: string }) => { const idx = drawings.findIndex((x) => x.id === id); if (idx >= 0) drawings.splice(idx, 1); io.emit('drawings:list', drawings) })
  socket.on('drawing:clear', ({ symbol }: { symbol?: string }) => { if (symbol) { for (let i = drawings.length - 1; i >= 0; i--) if (drawings[i].symbol === symbol) drawings.splice(i, 1) } else drawings.length = 0; io.emit('drawings:list', drawings) })

  // Copy trade
  socket.on('copytrade:add', (sub: any) => { sub.id = sub.id || 'sub_' + Math.random().toString(36).slice(2); copySubs.push(sub); io.emit('copytrade:list', copySubs) })
  socket.on('copytrade:delete', ({ id }: { id: string }) => { const idx = copySubs.findIndex((x) => x.id === id); if (idx >= 0) copySubs.splice(idx, 1); io.emit('copytrade:list', copySubs) })

  // Journal
  socket.on('journal:add', (entry: any) => { entry.id = entry.id || 'je_' + Math.random().toString(36).slice(2); journal.unshift(entry); io.emit('journal:new', entry) })

  // Backtest (simple SMA crossover menggunakan tick history yang dikirim Python)
  socket.on('backtest:run', (cfg: any) => {
    // Backtest sekarang butuh tick history dari Python bridge
    // Untuk sementara, return info
    socket.emit('backtest:result', {
      ok: false, msg: 'Backtest membutuhkan tick history dari MT5. Jalankan dengan Python bridge yang terhubung ke MT5 real.',
    })
  })

  socket.on('error', (err: any) => console.error(`[socket ${socket.id}] error:`, err?.message ?? err))
})

httpServer.listen(PORT, () => {
  console.log(`FINEX Node Bridge v3.0 (Non-Trading) on port ${PORT}`)
  console.log('Python bridge (port 3004) handles: MT5, trading, prices, positions')
  console.log('Node bridge (port 3005) handles: alerts, drawings, copytrade, journal, news')
})

// Graceful shutdown
process.on('SIGHUP', () => console.log('[INFO] SIGHUP - keep alive'))
process.on('SIGTERM', () => { httpServer.close(() => process.exit(0)) })
process.on('SIGINT', () => { httpServer.close(() => process.exit(0)) })
process.on('uncaughtException', (err) => console.error('[FATAL]', err.message))
process.on('unhandledRejection', (err) => console.error('[FATAL]', err))

setInterval(() => { /* heartbeat */ }, 60000)
