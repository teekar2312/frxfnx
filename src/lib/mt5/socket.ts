'use client'

import { io, type Socket } from 'socket.io-client'
import { useEffect, useRef } from 'react'
import { useMarketStore } from '@/store/market'
import { useExtMarketStore } from '@/store/extended'
import type { LogEntry, Mt5Status, NewsEvent, Position, SymbolPrice } from '@/types'
import type { AccountConfig, AlertEvent, AlertRule, AutoTradeRule, CopyTradeSub, DrawingObject, PendingOrder, TradeHistory, JournalEntry } from '@/lib/types/trade'

// ============================================================
// DUA Socket.IO connections:
//   - mt5Socket (port 3004) = Python bridge = real MT5 (prices, trading, positions)
//   - auxSocket (port 3005) = Node bridge = non-trading (alerts, drawings, copytrade, journal)
// ============================================================

let mt5Socket: Socket | null = null
let auxSocket: Socket | null = null
let isInitialized = false

function ensureSockets(): Socket | null {
  if (typeof window === 'undefined') return null
  if (mt5Socket && auxSocket && isInitialized) return mt5Socket

  // --- MT5 Socket (port 3004 — Python bridge, real MT5) ---
  mt5Socket = io('/?XTransformPort=3004', {
    transports: ['polling', 'websocket'],
    forceNew: true,
    reconnection: true,
    reconnectionAttempts: 20,
    reconnectionDelay: 1500,
    timeout: 20000,
    upgrade: true,
    autoConnect: true,
  })

  mt5Socket.on('connect', () => {
    console.log('[mt5-socket] Connected to Python bridge (port 3004)')
    useMarketStore.getState().setSocketReady(true)
  })
  mt5Socket.on('disconnect', () => {
    console.log('[mt5-socket] Disconnected from Python bridge')
    useMarketStore.getState().setSocketReady(false)
  })
  mt5Socket.on('connect_error', (err: any) => {
    console.log('[mt5-socket] Connection error:', err?.message)
    useMarketStore.getState().setSocketReady(false)
  })

  // MT5 events dari Python bridge (real data)
  mt5Socket.on('mt5:status', (s: Mt5Status) => useMarketStore.getState().setMt5(s))
  mt5Socket.on('price:tick', (data: { ts: number; prices: SymbolPrice[] }) => {
    for (const p of data.prices) useMarketStore.getState().setPrice(p)
  })
  mt5Socket.on('positions:update', (ps: Position[]) => useMarketStore.getState().setPositions(ps))
  mt5Socket.on('mt5:launch:result', (r: any) => {
    console.log('[mt5-socket] Launch result:', r)
  })
  mt5Socket.on('log', (l: LogEntry) => useMarketStore.getState().addLog(l))

  // Pending orders dari Python bridge (real MT5 pending orders)
  mt5Socket.on('pending:orders:update', (p: PendingOrder[]) => useExtMarketStore.getState().setPendingOrders(p))
  mt5Socket.on('pending:filled', ({ pendingTicket }: { pendingTicket: number; positionTicket: number }) => {
    const cur = useExtMarketStore.getState().pendingOrders
    useExtMarketStore.getState().setPendingOrders(cur.filter((p) => p.ticket !== pendingTicket))
  })

  // Trade history dari Python bridge (real MT5 deals)
  mt5Socket.on('history:trades', (t: TradeHistory[]) => useExtMarketStore.getState().setTradeHistory(t))

  // Trading results dari Python bridge (dipakai oleh emitMt5 promise)
  mt5Socket.on('trade:open:result', (r: any) => { /* handled by emitMt5 */ })
  mt5Socket.on('trade:close:result', (r: any) => { /* handled by emitMt5 */ })
  mt5Socket.on('trade:modify:result', (r: any) => { /* handled by emitMt5 */ })
  mt5Socket.on('trade:partial:result', (r: any) => { /* handled by emitMt5 */ })
  mt5Socket.on('trade:reverse:result', (r: any) => { /* handled by emitMt5 */ })
  mt5Socket.on('trade:flatten:result', (r: any) => { /* handled by emitMt5 */ })
  mt5Socket.on('pending:place:result', (r: any) => { /* handled by emitMt5 */ })
  mt5Socket.on('pending:cancel:result', (r: any) => { /* handled by emitMt5 */ })

  // --- Aux Socket (port 3005 — Node bridge, non-trading) ---
  auxSocket = io('/?XTransformPort=3005', {
    transports: ['polling', 'websocket'],
    forceNew: true,
    reconnection: true,
    reconnectionAttempts: 20,
    reconnectionDelay: 1500,
    timeout: 20000,
    upgrade: true,
    autoConnect: true,
  })

  auxSocket.on('connect', () => {
    console.log('[aux-socket] Connected to Node bridge (port 3005)')
  })
  auxSocket.on('disconnect', () => {
    console.log('[aux-socket] Disconnected from Node bridge')
  })
  auxSocket.on('connect_error', (err: any) => {
    console.log('[aux-socket] Connection error (non-critical):', err?.message)
  })

  // Non-trading events dari Node bridge
  auxSocket.on('news:snapshot', (n: NewsEvent[]) => useMarketStore.getState().setNews(n))
  auxSocket.on('news:update', (n: NewsEvent) => useMarketStore.getState().upsertNews(n))
  auxSocket.on('log', (l: LogEntry) => useMarketStore.getState().addLog(l))
  auxSocket.on('alerts:rules', (a: AlertRule[]) => useExtMarketStore.getState().setAlertRules(a))
  auxSocket.on('alerts:list', (e: AlertEvent[]) => useExtMarketStore.getState().setAlertEvents(e))
  auxSocket.on('alert:event', (e: AlertEvent) => {
    useExtMarketStore.setState((s) => ({ alertEvents: [e, ...s.alertEvents].slice(0, 30) }))
  })
  auxSocket.on('autotrade:rules', (r: AutoTradeRule[]) => useExtMarketStore.getState().setAutoTradeRules(r))
  auxSocket.on('accounts:list', (a: AccountConfig[]) => useExtMarketStore.getState().setAccounts(a))
  auxSocket.on('drawings:list', (d: DrawingObject[]) => useExtMarketStore.getState().setDrawings(d))
  auxSocket.on('copytrade:list', (c: CopyTradeSub[]) => useExtMarketStore.getState().setCopySubs(c))
  auxSocket.on('journal:new', (e: JournalEntry) => useExtMarketStore.getState().addJournalEntry(e))
  auxSocket.on('backtest:result', (r: any) => { /* handled by promise */ })

  isInitialized = true
  return mt5Socket
}

export function useMt5Socket() {
  const socketRef = useRef<Socket | null>(null)
  const socketReady = useMarketStore((s) => s.socketReady)

  useEffect(() => {
    socketRef.current = ensureSockets()
  }, [])

  // Helper: emit ke MT5 socket (Python bridge) dengan promise result
  const emitMt5 = (event: string, data?: any) =>
    new Promise((resolve) => {
      const s = mt5Socket
      if (!s || !s.connected) return resolve({ ok: false, msg: 'Python bridge belum terhubung' })
      let resolved = false
      const handler = (r: any) => {
        if (resolved) return
        resolved = true
        const resultEvent = `${event}:result`
        s.off(resultEvent, handler)
        resolve(r)
      }
      const resultEvent = `${event}:result`
      s.on(resultEvent, handler)
      s.emit(event, data ?? {})
      setTimeout(() => {
        if (resolved) return
        resolved = true
        s.off(resultEvent, handler)
        resolve({ ok: false, msg: 'Timeout — Python bridge tidak merespon' })
      }, 30000)
    })

  // Helper: emit ke Aux socket (Node bridge)
  const emitAux = (event: string, data?: any) => {
    auxSocket?.emit(event, data)
  }

  return {
    socket: socketRef.current,
    isReady: socketReady,

    // --- MT5 Trading (port 3004 — Python bridge, real MT5) ---
    launchMt5: (payload?: { path?: string; login?: string; password?: string; server?: string }) =>
      emitMt5('mt5:launch', payload),
    disconnectMt5: () => mt5Socket?.emit('mt5:disconnect'),

    openTrade: (p: { symbol: string; side: 'BUY' | 'SELL'; lots: number; sl?: number; tp?: number; isAuto?: boolean; strategyId?: string }) =>
      emitMt5('trade:open', p),
    closeTrade: (ticket: number) =>
      emitMt5('trade:close', { ticket }),
    modifyTrade: (ticket: number, sl?: number, tp?: number) =>
      emitMt5('trade:modify', { ticket, sl, tp }),
    partialClose: (ticket: number, fraction: number) =>
      emitMt5('trade:partial', { ticket, fraction }),
    reversePosition: (ticket: number) =>
      emitMt5('trade:reverse', { ticket }),
    flattenAll: () =>
      emitMt5('trade:flatten'),
    placePendingOrder: (p: any) =>
      emitMt5('pending:place', p),
    cancelPendingOrder: (ticket: number) =>
      emitMt5('pending:cancel', { ticket }),

    // --- Non-Trading (port 3005 — Node bridge) ---
    analyzeNews: (id: string) =>
      new Promise((resolve) => {
        auxSocket?.emit('news:analyze', { id })
        auxSocket?.once('news:analyze:result', (r: any) => resolve(r))
      }),
    addNews: (ev: NewsEvent) => emitAux('news:add', ev),
    setAlertRules: (rules: AlertRule[]) => emitAux('alerts:rules:set', rules),
    ackAlert: (id: string) => emitAux('alert:ack', { id }),
    addAlertRule: (rule: AlertRule) => emitAux('alert:add', rule),
    deleteAlertRule: (id: string) => emitAux('alert:delete', { id }),
    setAutoTradeRules: (rules: AutoTradeRule[]) => emitAux('autotrade:rules:set', rules),
    setTradingSession: (session: string) => {
      // Kirim ke BOTH bridges (Python untuk schedule check, Node untuk UI)
      mt5Socket?.emit('trading:session:set', { session })
      auxSocket?.emit('trading:session:set', { session })
    },
    switchAccount: (id: string) => emitAux('accounts:switch', { id }),
    addAccount: (acc: AccountConfig) => emitAux('accounts:add', acc),
    deleteAccount: (id: string) => emitAux('accounts:delete', { id }),
    addDrawing: (d: DrawingObject) => emitAux('drawing:add', d),
    updateDrawing: (d: DrawingObject) => emitAux('drawing:update', d),
    deleteDrawing: (id: string) => emitAux('drawing:delete', { id }),
    clearDrawings: (symbol?: string) => emitAux('drawing:clear', { symbol }),
    addCopySub: (sub: CopyTradeSub) => emitAux('copytrade:add', sub),
    deleteCopySub: (id: string) => emitAux('copytrade:delete', { id }),
    getTradeHistory: (limit?: number) => {
      if (mt5Socket?.connected) mt5Socket.emit('history:trades:get', { limit })
    },
    addJournalEntry: (entry: JournalEntry) => emitAux('journal:add', entry),
    runBacktest: (cfg: any) =>
      new Promise((resolve) => {
        auxSocket?.emit('backtest:run', cfg)
        auxSocket?.once('backtest:result', (r: any) => resolve(r))
      }),
  }
}

export function getMt5Socket() { return mt5Socket }
export function getAuxSocket() { return auxSocket }
