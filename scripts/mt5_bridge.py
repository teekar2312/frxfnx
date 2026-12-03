# FINEX Forex Trading Platform — Python MT5 Bridge v2.0
# Socket.IO Server dengan real MT5 connection
#
# Jalankan di Windows 11 + Python 3.14 + MetaTrader5:
#   pip install -r scripts/requirements.txt
#   python scripts/mt5_bridge.py
#
# Socket.IO server di port 3004 (sama seperti Node bridge sebelumnya)
# Frontend Next.js connect ke sini via Caddy proxy

from __future__ import annotations

import os
import sys
import json
import time
import signal
import subprocess
import threading
from datetime import datetime
from typing import Optional

# Load .env
try:
    from dotenv import load_dotenv
    load_dotenv()
except ImportError:
    pass

# MetaTrader5 (Windows only)
try:
    import MetaTrader5 as mt5
except ImportError:
    mt5 = None  # type: ignore

# Socket.IO server
try:
    import socketio
    from wsgiref.simple_server import make_server
except ImportError:
    print("[ERROR] python-socketio belum install. Jalankan: pip install python-socketio")
    sys.exit(1)

# ============================================================
# CONFIG
# ============================================================

PORT = int(os.getenv("BRIDGE_PORT", "3004"))
HOST = os.getenv("BRIDGE_HOST", "0.0.0.0")

CONFIG: dict = {
    "mt5_path": os.getenv("MT5_PATH", r"C:\Program Files\FINEX Indonesia\MetaTrader 5\terminal64.exe"),
    "mt5_login": int(os.getenv("MT5_LOGIN", "0") or "0"),
    "mt5_password": os.getenv("MT5_PASSWORD", ""),
    "mt5_server": os.getenv("MT5_SERVER", "FINEX-Live"),
    "mt5_auto_launch": os.getenv("MT5_AUTO_LAUNCH", "true").lower() in ("true", "1", "yes"),
    "symbols": os.getenv("MT5_SYMBOLS", "XAU/USD,EUR/USD,GBP/USD,USD/JPY").split(","),
    "trading_start": os.getenv("TRADING_START", "08:00"),
    "trading_end": os.getenv("TRADING_END", "23:30"),
    "block_weekend": os.getenv("BLOCK_WEEKEND", "true").lower() in ("true", "1", "yes"),
    "trading_session": os.getenv("TRADING_SESSION", "all"),
    "risk_per_trade_pct": float(os.getenv("RISK_PER_TRADE_PCT", "0.5")),
    "daily_stop_pct": float(os.getenv("DAILY_STOP_PCT", "3.0")),
    "weekly_stop_pct": float(os.getenv("WEEKLY_STOP_PCT", "5.0")),
}

# ============================================================
# SESSION DEFS (mirror frontend src/lib/mt5/sessions.ts)
# ============================================================

SESSION_DEFS = {
    "all": {"start": 0, "end": 24, "cross_midnight": False},
    "sydney": {"start": 5, "end": 14, "cross_midnight": False},
    "tokyo": {"start": 7, "end": 16, "cross_midnight": False},
    "london": {"start": 15, "end": 24, "cross_midnight": False},
    "newyork": {"start": 20, "end": 29, "cross_midnight": True},
    "overlap_sydney_tokyo": {"start": 7, "end": 14, "cross_midnight": False},
    "overlap_london_ny": {"start": 20, "end": 24, "cross_midnight": False},
}

current_session = CONFIG.get("trading_session", "all")

# ============================================================
# PIP / SYMBOL CONFIG
# ============================================================

PIP_SIZE = {"XAU/USD": 0.10, "EUR/USD": 0.0001, "GBP/USD": 0.0001, "USD/JPY": 0.01}
PIP_VALUE_PER_LOT = {"XAU/USD": 10.0, "EUR/USD": 10.0, "GBP/USD": 10.0, "USD/JPY": 9.0}

# ============================================================
# MT5 CONNECTION STATE
# ============================================================

mt5_connected = False
mt5_launching = False
mt5_account = {
    "connected": False, "launching": False, "broker": "FINEX Indonesia",
    "equity": 0, "balance": 0, "margin": 0, "freeMargin": 0,
    "marginLevel": 0, "leverage": 500, "currency": "USD",
}

# ============================================================
# SOCKET.IO SERVER
# ============================================================

sio = socketio.Server(cors_allowed_origins="*")
app = socketio.WSGIApp(sio)

def log_event(level, source, message, details=None):
    """Emit log ke semua client + print ke console."""
    ts = datetime.now().isoformat()
    print(f"[{level}] [{source}] {message}")
    sio.emit("log", {
        "id": f"log_{int(time.time()*1000)}",
        "level": level, "source": source, "message": message,
        "details": details, "timestamp": ts,
    })

# ============================================================
# MT5 LAUNCH & CONNECT
# ============================================================

def ensure_mt5_running():
    """Auto-launch terminal64.exe jika belum running."""
    global mt5_launching
    if sys.platform != "win32" or mt5 is None:
        return False
    try:
        out = subprocess.check_output(["tasklist", "/FI", "IMAGENAME eq terminal64.exe"], shell=True).decode()
        if "terminal64.exe" in out:
            return True
    except Exception:
        pass
    path = CONFIG.get("mt5_path", "")
    if not path or not os.path.exists(path):
        return False
    mt5_launching = True
    sio.emit("mt5:status", get_mt5_status())
    subprocess.Popen([path])
    time.sleep(8)
    mt5_launching = False
    return True

def connect_mt5() -> bool:
    """Connect ke MT5 terminal dan login."""
    global mt5_connected, mt5_account
    if mt5 is None:
        log_event("error", "mt5", "MetaTrader5 module tidak tersedia. Install: pip install MetaTrader5")
        return False
    if not mt5.initialize():
        log_event("error", "mt5", f"initialize() failed: {mt5.last_error()}")
        return False
    info = mt5.account_info()
    if info is None:
        login = CONFIG.get("mt5_login", 0)
        if login == 0:
            log_event("error", "mt5", "MT5_LOGIN belum di-set di .env. Edit .env dan isi MT5_LOGIN, MT5_PASSWORD, MT5_SERVER")
            mt5.shutdown()
            return False
        authorized = mt5.login(login, password=CONFIG.get("mt5_password", ""), server=CONFIG.get("mt5_server", "FINEX-Live"))
        if not authorized:
            log_event("error", "mt5", f"login() failed: {mt5.last_error()}")
            mt5.shutdown()
            return False
        info = mt5.account_info()
    if info:
        mt5_connected = True
        mt5_account.update({
            "connected": True, "launching": False,
            "login": str(info.login), "server": CONFIG.get("mt5_server", ""),
            "equity": float(info.equity), "balance": float(info.balance),
            "margin": float(info.margin), "freeMargin": float(info.margin_free),
            "marginLevel": float(info.margin_level) if info.margin_level else 0,
            "leverage": int(info.leverage), "currency": info.currency,
            "connectedAt": datetime.now().isoformat(),
        })
        log_event("info", "mt5", f"Connected: #{info.login} balance={info.balance} equity={info.equity} leverage=1:{info.leverage}")
    return True

def disconnect_mt5():
    """Disconnect dari MT5."""
    global mt5_connected, mt5_account
    if mt5 is not None:
        mt5.shutdown()
    mt5_connected = False
    mt5_account["connected"] = False
    mt5_account["connectedAt"] = None
    log_event("warn", "mt5", "MT5 disconnected")
    sio.emit("mt5:status", get_mt5_status())

def get_mt5_status():
    return dict(mt5_account)

# ============================================================
# TRADING SCHEDULE (WIB timezone-aware)
# ============================================================

try:
    from datetime import timezone, timedelta
    WIB = timezone(timedelta(hours=7))
except ImportError:
    WIB = None

def get_wib_now():
    """Return current time in WIB (UTC+7)."""
    if WIB:
        return datetime.now(WIB)
    # Fallback: pakai local time (asumsi server di WIB)
    return datetime.now()

def is_weekend(now=None):
    now = now or get_wib_now()
    return now.weekday() >= 5

def is_trading_allowed(now=None):
    now = now or get_wib_now()
    if CONFIG.get("block_weekend", True) and is_weekend(now):
        return False
    session = current_session
    if session == "all" or not session:
        sh, sm = map(int, CONFIG.get("trading_start", "08:00").split(":"))
        eh, em = map(int, CONFIG.get("trading_end", "23:30").split(":"))
        cur = now.hour * 60 + now.minute
        return (sh * 60 + sm) <= cur <= (eh * 60 + em)
    s = SESSION_DEFS.get(session)
    if not s:
        return False
    hour = now.hour
    if s["cross_midnight"]:
        end_adj = s["end"] - 24
        return hour >= s["start"] or hour < end_adj
    return s["start"] <= hour < s["end"]

# ============================================================
# REAL MT5 OPERATIONS
# ============================================================

def fetch_ticks():
    """Ambil real tick dari MT5 untuk semua symbols."""
    if mt5 is None or not mt5_connected:
        return []
    out = []
    for sym in CONFIG["symbols"]:
        mt5_sym = sym.replace("/", "")
        info = mt5.symbol_info(mt5_sym)
        if info is None:
            continue
        tick = mt5.symbol_info_tick(mt5_sym)
        if tick is None:
            continue
        out.append({
            "symbol": sym, "bid": tick.bid, "ask": tick.ask,
            "digits": info.digits, "time": int(tick.time),
        })
    return out

def fetch_positions():
    """Ambil real positions dari MT5."""
    if mt5 is None or not mt5_connected:
        return []
    positions = mt5.positions_get()
    if positions is None:
        return []
    out = []
    for p in positions:
        sym = p.symbol
        # Convert MT5 symbol format (XAUUSD → XAU/USD)
        display_sym = sym
        for s in CONFIG["symbols"]:
            if s.replace("/", "") == sym:
                display_sym = s
                break
        tick = mt5.symbol_info_tick(sym)
        bid = tick.bid if tick else 0
        ask = tick.ask if tick else 0
        side = "BUY" if p.type == mt5.POSITION_TYPE_BUY else "SELL"
        profit = p.profit
        # Hitung P&L pips
        pip = PIP_SIZE.get(display_sym, 0.0001)
        if side == "BUY":
            pnl_pips = (bid - p.price_open) / pip
        else:
            pnl_pips = (p.price_open - ask) / pip
        out.append({
            "ticket": p.ticket, "symbol": display_sym, "side": side,
            "lots": float(p.volume), "openPrice": float(p.price_open),
            "sl": float(p.sl) if p.sl else None,
            "tp": float(p.tp) if p.tp else None,
            "openTime": datetime.fromtimestamp(p.time).isoformat(),
            "profit": float(profit), "bid": bid, "ask": ask,
            "durationMs": int((time.time() - p.time) * 1000),
            "isAuto": False, "pnlPips": round(pnl_pips, 1),
        })
    return out

def open_market(symbol, side, lots, sl=None, tp=None):
    """Kirim real order ke MT5 broker."""
    if not mt5_connected or mt5 is None:
        return {"ok": False, "msg": "MT5 belum terhubung"}
    if not is_trading_allowed():
        return {"ok": False, "msg": "Di luar jam trading (atau akhir pekan)"}
    mt5_sym = symbol.replace("/", "")
    tick = mt5.symbol_info_tick(mt5_sym)
    info = mt5.symbol_info(mt5_sym)
    if not tick or not info:
        return {"ok": False, "msg": f"Symbol {symbol} tidak tersedia"}
    # Cek spread
    spread_pips = (tick.ask - tick.bid) / PIP_SIZE.get(symbol, 0.0001)
    max_spread = 8 if "XAU" in symbol else 5
    if spread_pips > max_spread:
        return {"ok": False, "msg": f"Spread terlalu lebar ({spread_pips:.1f} pips > {max_spread})"}
    price = tick.ask if side == "BUY" else tick.bid
    sl_price = round(sl, info.digits) if sl else 0.0
    tp_price = round(tp, info.digits) if tp else 0.0
    order_type = mt5.ORDER_TYPE_BUY if side == "BUY" else mt5.ORDER_TYPE_SELL
    request = {
        "action": mt5.TRADE_ACTION_DEAL,
        "symbol": mt5_sym,
        "volume": float(lots),
        "type": order_type,
        "price": price,
        "sl": sl_price,
        "tp": tp_price,
        "deviation": 20,
        "magic": 99001,
        "comment": "FINEX-FOREX",
        "type_time": mt5.ORDER_TIME_GTC,
        "type_filling": mt5.ORDER_FILLING_IOC,
    }
    result = mt5.order_send(request)
    if result is None:
        return {"ok": False, "msg": f"order_send() failed: {mt5.last_error()}"}
    if result.retcode != mt5.TRADE_RETCODE_DONE:
        return {"ok": False, "msg": f"retcode={result.retcode}", "comment": result.comment}
    log_event("info", "trading", f"OPEN {side} {lots} {symbol} @ {price}", {"ticket": result.order, "sl": sl_price, "tp": tp_price})
    return {"ok": True, "ticket": result.order}

def close_position(ticket):
    """Tutup posisi real di MT5."""
    if not mt5_connected or mt5 is None:
        return {"ok": False, "msg": "MT5 belum terhubung"}
    positions = mt5.positions_get(ticket=ticket)
    if not positions:
        return {"ok": False, "msg": f"Posisi #{ticket} tidak ditemukan"}
    p = positions[0]
    sym = p.symbol
    tick = mt5.symbol_info_tick(sym)
    info = mt5.symbol_info(sym)
    if not tick or not info:
        return {"ok": False, "msg": "Tick/info unavailable"}
    side = "SELL" if p.type == mt5.POSITION_TYPE_BUY else "BUY"
    price = tick.bid if side == "SELL" else tick.ask
    order_type = mt5.ORDER_TYPE_SELL if side == "SELL" else mt5.ORDER_TYPE_BUY
    request = {
        "action": mt5.TRADE_ACTION_DEAL,
        "symbol": sym,
        "volume": float(p.volume),
        "type": order_type,
        "position": ticket,
        "price": price,
        "deviation": 20,
        "magic": p.magic,
        "comment": f"close #{ticket}",
        "type_time": mt5.ORDER_TIME_GTC,
        "type_filling": mt5.ORDER_FILLING_IOC,
    }
    result = mt5.order_send(request)
    if result is None or result.retcode != mt5.TRADE_RETCODE_DONE:
        return {"ok": False, "msg": f"close failed: retcode={result.retcode if result else 'None'}"}
    profit = p.profit
    log_event("info", "trading", f"CLOSE #{ticket} P&L={profit}", {"ticket": ticket, "profit": profit})
    return {"ok": True, "profit": float(profit)}

def modify_position(ticket, sl=None, tp=None):
    """Modifikasi SL/TP posisi real di MT5."""
    if not mt5_connected or mt5 is None:
        return {"ok": False, "msg": "MT5 belum terhubung"}
    positions = mt5.positions_get(ticket=ticket)
    if not positions:
        return {"ok": False, "msg": "Posisi tidak ditemukan"}
    p = positions[0]
    info = mt5.symbol_info(p.symbol)
    request = {
        "action": mt5.TRADE_ACTION_SLTP,
        "symbol": p.symbol,
        "position": ticket,
        "sl": round(sl, info.digits) if sl is not None else p.sl,
        "tp": round(tp, info.digits) if tp is not None else p.tp,
    }
    result = mt5.order_send(request)
    if result is None or result.retcode != mt5.TRADE_RETCODE_DONE:
        return {"ok": False, "msg": "modify failed"}
    log_event("info", "trading", f"MODIFY #{ticket} SL={sl} TP={tp}")
    return {"ok": True}

def place_pending_order(symbol, order_type, lots, trigger_price, sl=None, tp=None):
    """Tempatkan pending order real di MT5."""
    if not mt5_connected or mt5 is None:
        return {"ok": False, "msg": "MT5 belum terhubung"}
    if not is_trading_allowed():
        return {"ok": False, "msg": "Di luar jam trading"}
    mt5_sym = symbol.replace("/", "")
    info = mt5.symbol_info(mt5_sym)
    if not info:
        return {"ok": False, "msg": f"Symbol {symbol} tidak tersedia"}
    type_map = {
        "BUY_STOP": mt5.ORDER_TYPE_BUY_STOP,
        "SELL_STOP": mt5.ORDER_TYPE_SELL_STOP,
        "BUY_LIMIT": mt5.ORDER_TYPE_BUY_LIMIT,
        "SELL_LIMIT": mt5.ORDER_TYPE_SELL_LIMIT,
    }
    mt5_type = type_map.get(order_type)
    if mt5_type is None:
        return {"ok": False, "msg": f"Unknown order type: {order_type}"}
    request = {
        "action": mt5.TRADE_ACTION_PENDING,
        "symbol": mt5_sym,
        "volume": float(lots),
        "type": mt5_type,
        "price": float(trigger_price),
        "sl": round(sl, info.digits) if sl else 0.0,
        "tp": round(tp, info.digits) if tp else 0.0,
        "magic": 99002,
        "comment": "FINEX-PENDING",
        "type_time": mt5.ORDER_TIME_GTC,
        "type_filling": mt5.ORDER_FILLING_RETURN,
    }
    result = mt5.order_send(request)
    if result is None or result.retcode != mt5.TRADE_RETCODE_DONE:
        return {"ok": False, "msg": f"pending failed: retcode={result.retcode if result else 'None'}"}
    log_event("info", "trading", f"PENDING {order_type} {lots} {symbol} @ {trigger_price}", {"ticket": result.order})
    return {"ok": True, "ticket": result.order}

def cancel_pending_order(ticket):
    """Batalkan pending order real di MT5."""
    if not mt5_connected or mt5 is None:
        return {"ok": False, "msg": "MT5 belum terhubung"}
    request = {
        "action": mt5.TRADE_ACTION_REMOVE,
        "order": ticket,
    }
    result = mt5.order_send(request)
    if result is None or result.retcode != mt5.TRADE_RETCODE_DONE:
        return {"ok": False, "msg": f"cancel failed: retcode={result.retcode if result else 'None'}"}
    log_event("info", "trading", f"PENDING #{ticket} CANCELLED")
    return {"ok": True}

# ============================================================
# BACKGROUND THREADS — emit real data ke client
# ============================================================

def tick_thread():
    """Emit real tick setiap 1 detik."""
    while True:
        if mt5_connected:
            ticks = fetch_ticks()
            if ticks:
                sio.emit("price:tick", {"ts": int(time.time() * 1000), "prices": ticks})
        time.sleep(1)

def positions_thread():
    """Emit real positions setiap 1 detik."""
    while True:
        if mt5_connected:
            positions = fetch_positions()
            sio.emit("positions:update", positions)
        time.sleep(1)

def account_thread():
    """Emit real account info setiap 5 detik."""
    while True:
        if mt5_connected and mt5 is not None:
            info = mt5.account_info()
            if info:
                mt5_account.update({
                    "equity": float(info.equity), "balance": float(info.balance),
                    "margin": float(info.margin), "freeMargin": float(info.margin_free),
                    "marginLevel": float(info.margin_level) if info.margin_level else 0,
                    "leverage": int(info.leverage),
                })
                sio.emit("mt5:status", get_mt5_status())
        time.sleep(5)

def pending_orders_thread():
    """Emit real pending orders dari MT5 setiap 2 detik."""
    while True:
        if mt5_connected and mt5 is not None:
            orders = mt5.orders_get()
            if orders:
                pending = []
                for o in orders:
                    display_sym = o.symbol
                    for s in CONFIG["symbols"]:
                        if s.replace("/", "") == o.symbol:
                            display_sym = s
                            break
                    order_type = "BUY_STOP" if o.type == mt5.ORDER_TYPE_BUY_STOP else \
                                 "SELL_STOP" if o.type == mt5.ORDER_TYPE_SELL_STOP else \
                                 "BUY_LIMIT" if o.type == mt5.ORDER_TYPE_BUY_LIMIT else \
                                 "SELL_LIMIT"
                    pending.append({
                        "ticket": o.ticket, "symbol": display_sym,
                        "orderType": order_type, "lots": float(o.volume_current),
                        "triggerPrice": float(o.price_open),
                        "sl": float(o.sl) if o.sl else None,
                        "tp": float(o.tp) if o.tp else None,
                        "status": "pending", "isAuto": False,
                        "createdAt": datetime.fromtimestamp(o.time_setup).isoformat(),
                    })
                sio.emit("pending:orders:update", pending)
            else:
                sio.emit("pending:orders:update", [])
        time.sleep(2)

# ============================================================
# SOCKET.IO HANDLERS
# ============================================================

@sio.event
def connect(sid, environ):
    print(f"[WS] Client connected: {sid}")
    sio.emit("mt5:status", get_mt5_status(), to=sid)
    if mt5_connected:
        ticks = fetch_ticks()
        if ticks:
            sio.emit("price:tick", {"ts": int(time.time() * 1000), "prices": ticks}, to=sid)
        sio.emit("positions:update", fetch_positions(), to=sid)

@sio.event
def disconnect(sid):
    print(f"[WS] Client disconnected: {sid}")

@sio.on("mt5:launch")
def handle_launch(sid, data):
    """Launch MT5 terminal + connect."""
    global mt5_launching
    if mt5_connected:
        sio.emit("mt5:launch:result", {"ok": True, "msg": "Already connected"}, to=sid)
        return
    mt5_launching = True
    sio.emit("mt5:status", get_mt5_status())
    ensure_mt5_running()
    ok = connect_mt5()
    mt5_launching = False
    sio.emit("mt5:launch:result", {"ok": ok, "msg": "Connected" if ok else "Failed"}, to=sid)
    sio.emit("mt5:status", get_mt5_status())

@sio.on("mt5:disconnect")
def handle_disconnect(sid, data=None):
    disconnect_mt5()

@sio.on("trade:open")
def handle_open(sid, data):
    result = open_market(data.get("symbol"), data.get("side"), data.get("lots"),
                         data.get("sl"), data.get("tp"))
    sio.emit("trade:open:result", result, to=sid)

@sio.on("trade:close")
def handle_close(sid, data):
    result = close_position(data.get("ticket"))
    sio.emit("trade:close:result", result, to=sid)

@sio.on("trade:modify")
def handle_modify(sid, data):
    result = modify_position(data.get("ticket"), data.get("sl"), data.get("tp"))
    sio.emit("trade:modify:result", result, to=sid)

@sio.on("pending:place")
def handle_pending(sid, data):
    result = place_pending_order(data.get("symbol"), data.get("orderType"),
                                 data.get("lots"), data.get("triggerPrice"),
                                 data.get("sl"), data.get("tp"))
    sio.emit("pending:place:result", result, to=sid)

@sio.on("pending:cancel")
def handle_pending_cancel(sid, data):
    result = cancel_pending_order(data.get("ticket"))
    sio.emit("pending:cancel:result", result, to=sid)

@sio.on("trading:session:set")
def handle_session(sid, data):
    global current_session
    session = data.get("session", "all")
    if session in SESSION_DEFS:
        current_session = session
        log_event("info", "scheduler", f"Trading session: {session}")

@sio.on("history:trades:get")
def handle_history(sid, data):
    """Ambil trade history dari MT5 (deals yang sudah close)."""
    if not mt5_connected or mt5 is None:
        sio.emit("history:trades", [], to=sid)
        return
    limit = data.get("limit", 50) if data else 50
    from_date = datetime.now() - timedelta(days=30)
    deals = mt5.history_deals_get(from_date, datetime.now())
    if not deals:
        sio.emit("history:trades", [], to=sid)
        return
    trades = []
    for d in deals[-limit:]:
        if d.entry == mt5.DEAL_ENTRY_OUT:
            display_sym = d.symbol
            for s in CONFIG["symbols"]:
                if s.replace("/", "") == d.symbol:
                    display_sym = s
                    break
            side = "BUY" if d.type == mt5.DEAL_TYPE_BUY else "SELL"
            pip = PIP_SIZE.get(display_sym, 0.0001)
            pnl_pips = round(d.profit / (d.volume * PIP_VALUE_PER_LOT.get(display_sym, 10)), 1) if d.volume else 0
            trades.append({
                "ticket": d.position_id, "symbol": display_sym, "side": side,
                "lots": float(d.volume), "openPrice": float(d.price), "closePrice": float(d.price),
                "openTime": datetime.fromtimestamp(d.time).isoformat(),
                "closeTime": datetime.fromtimestamp(d.time).isoformat(),
                "profit": float(d.profit), "pnlPips": pnl_pips,
                "isAuto": False, "closeReason": "manual",
                "durationMs": 0,
            })
    sio.emit("history:trades", trades, to=sid)

@sio.on("trade:flatten")
def handle_flatten(sid, data=None):
    """Tutup SEMUA posisi."""
    if not mt5_connected or mt5 is None:
        sio.emit("trade:flatten:result", {"closed": 0}, to=sid)
        return
    positions = mt5.positions_get()
    closed = 0
    if positions:
        for p in positions:
            r = close_position(p.ticket)
            if r.get("ok"):
                closed += 1
    sio.emit("trade:flatten:result", {"closed": closed}, to=sid)

@sio.on("trade:partial")
def handle_partial(sid, data):
    """Partial close — tutup sebagian posisi."""
    if not mt5_connected or mt5 is None:
        sio.emit("trade:partial:result", {"ok": False, "msg": "MT5 belum terhubung"}, to=sid)
        return
    ticket = data.get("ticket")
    fraction = data.get("fraction", 0.5)
    if not ticket or fraction <= 0 or fraction >= 1:
        sio.emit("trade:partial:result", {"ok": False, "msg": "Invalid ticket/fraction"}, to=sid)
        return
    positions = mt5.positions_get(ticket=ticket)
    if not positions:
        sio.emit("trade:partial:result", {"ok": False, "msg": "Posisi tidak ditemukan"}, to=sid)
        return
    p = positions[0]
    close_lots = round(p.volume * fraction, 2)
    if close_lots < 0.01 or close_lots >= p.volume:
        sio.emit("trade:partial:result", {"ok": False, "msg": "Lot tutup invalid"}, to=sid)
        return
    sym = p.symbol
    tick = mt5.symbol_info_tick(sym)
    info = mt5.symbol_info(sym)
    if not tick or not info:
        sio.emit("trade:partial:result", {"ok": False, "msg": "Tick tidak tersedia"}, to=sid)
        return
    side = "SELL" if p.type == mt5.POSITION_TYPE_BUY else "BUY"
    price = tick.bid if side == "SELL" else tick.ask
    order_type = mt5.ORDER_TYPE_SELL if side == "SELL" else mt5.ORDER_TYPE_BUY
    request = {
        "action": mt5.TRADE_ACTION_DEAL,
        "symbol": sym,
        "volume": float(close_lots),
        "type": order_type,
        "position": ticket,
        "price": price,
        "deviation": 20,
        "magic": p.magic,
        "comment": f"partial {fraction*100:.0f}%",
        "type_time": mt5.ORDER_TIME_GTC,
        "type_filling": mt5.ORDER_FILLING_IOC,
    }
    result = mt5.order_send(request)
    if result is None or result.retcode != mt5.TRADE_RETCODE_DONE:
        sio.emit("trade:partial:result", {"ok": False, "msg": f"partial failed: {result.retcode if result else 'None'}"}, to=sid)
        return
    log_event("info", "trading", f"PARTIAL CLOSE #{ticket} {fraction*100:.0f}% P&L={p.profit}", {"ticket": ticket, "fraction": fraction})
    sio.emit("trade:partial:result", {"ok": True, "remainingLots": float(p.volume - close_lots)}, to=sid)

@sio.on("trade:reverse")
def handle_reverse(sid, data):
    """Reverse posisi — close + open opposite."""
    if not mt5_connected or mt5 is None:
        sio.emit("trade:reverse:result", {"ok": False, "msg": "MT5 belum terhubung"}, to=sid)
        return
    ticket = data.get("ticket")
    if not ticket:
        sio.emit("trade:reverse:result", {"ok": False, "msg": "Ticket required"}, to=sid)
        return
    positions = mt5.positions_get(ticket=ticket)
    if not positions:
        sio.emit("trade:reverse:result", {"ok": False, "msg": "Posisi tidak ditemukan"}, to=sid)
        return
    p = positions[0]
    # Close existing
    r = close_position(ticket)
    if not r.get("ok"):
        sio.emit("trade:reverse:result", {"ok": False, "msg": f"Close failed: {r.get('msg')}"}, to=sid)
        return
    # Open opposite
    display_sym = None
    for s in CONFIG["symbols"]:
        if s.replace("/", "") == p.symbol:
            display_sym = s
            break
    if not display_sym:
        sio.emit("trade:reverse:result", {"ok": True, "msg": "Closed but cannot reopen (symbol not found)"}, to=sid)
        return
    new_side = "SELL" if p.type == mt5.POSITION_TYPE_BUY else "BUY"
    r2 = open_market(display_sym, new_side, float(p.volume))
    sio.emit("trade:reverse:result", {"ok": r2.get("ok", False), "ticket": r2.get("ticket")}, to=sid)

# ============================================================
# MAIN
# ============================================================

def main():
    print("=" * 60)
    print("FINEX Forex Trading Platform — Python MT5 Bridge v2.0")
    print("Socket.IO Server dengan REAL MT5 connection")
    print("=" * 60)
    print()

    # 1. Auto-launch MT5
    if CONFIG.get("mt5_auto_launch") and sys.platform == "win32":
        print("[INFO] Auto-launching MT5...")
        ensure_mt5_running()

    # 2. Connect MT5
    print("[INFO] Connecting to MT5...")
    connect_mt5()

    # 3. Start background threads
    print("[INFO] Starting background threads (ticks, positions, account)...")
    threading.Thread(target=tick_thread, daemon=True).start()
    threading.Thread(target=positions_thread, daemon=True).start()
    threading.Thread(target=account_thread, daemon=True).start()
    threading.Thread(target=pending_orders_thread, daemon=True).start()

    # 4. Display info
    if mt5_connected and mt5 is not None:
        info = mt5.account_info()
        print(f"\n[Account]  #{info.login}")
        print(f"  Balance:  ${info.balance:.2f}")
        print(f"  Equity:   ${info.equity:.2f}")
        print(f"  Leverage: 1:{info.leverage}")
        print(f"  Server:   {CONFIG.get('mt5_server')}")

    print(f"\n[Schedule] Session: {current_session}")
    print(f"  Window:   {CONFIG.get('trading_start')} - {CONFIG.get('trading_end')} WIB")
    print(f"  Weekend:  {'blocked' if CONFIG.get('block_weekend') else 'allowed'}")

    print(f"\n[Symbols] Monitoring: {', '.join(CONFIG['symbols'])}")

    print(f"\n[INFO] Socket.IO server starting on port {PORT}...")
    print("[INFO] Frontend Next.js connect via Caddy proxy (port 81)")
    print("[INFO] Ctrl+C untuk stop.")
    print("-" * 60)

    # 5. Start Socket.IO server
    httpd = make_server(HOST, PORT, app)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\n[INFO] Stopping...")
    finally:
        if mt5 is not None:
            mt5.shutdown()
            print("[OK] MT5 connection closed.")

if __name__ == "__main__":
    main()
